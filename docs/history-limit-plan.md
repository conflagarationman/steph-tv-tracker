# History limit plan (2026-12-08)

Steph's watch history (`progress.history`) kept only the newest 500 rows: `worker/merge.mjs`
and `index.html` both sliced to 500. Next year's Wrapped needs every row of 2027, and Jellyfin
auto-log will add rows she forgets to tap. This plan measures the problem, compares three fixes
and picks one.

## Where history lives

Not Worker KV. History is one array inside `progress.json` on the repo's `data` branch. The
Worker reads and writes that file through the GitHub Contents API on every sync (KV only holds
Face ID sessions). The page keeps the same document in `localStorage` and POSTs the whole thing
on each sync. The Home Hub reads the same file from raw.githubusercontent.com.

## Measured today

Source: `progress.json` on `data`, 2026-12-08 05:40 UTC.

| Measure | Value |
|---|---|
| Rows | 206 (oldest 2026-07-15, the day sync started) |
| Bytes per row | 109 compact (what the page sends), 151 pretty-printed (what the Worker commits) |
| Whole file | 53.7 KB (about 22.6 KB of it is not history) |
| Rows per month | Aug 41, Sep 28, Oct 55, Nov 36 (full months, mean 40, high 55); 43/month since Jul 15 |
| Row types | 193 watched, 4 added, 4 edited, 3 started, 2 finished |

**Auto-log rate.** Her Jellyfin account (`Steph.wilc`) finished 23 distinct episodes since
2026-09-28 (The Paper, Saturday Night Live, Eternally Yours), about 9 a month. She already taps
most of those herself; auto-log adds a row only when she didn't (5 such episodes in the last two
months: Eternally Yours E5 to E8 and SNL S52E6), and it never duplicates one she tapped. Expected
rate with auto-log: **about 45 to 50 rows a month**. High-side planning number: **60**.

**When 500 fills.** 294 rows of room at 43 to 60 a month: **between early May and late June
2027**. From then on every sync drops the oldest rows, so the 2027 Wrapped (opened in December)
would be missing January through roughly June.

## Limits of where it lives

| Limit | Value | What it means |
|---|---|---|
| GitHub Contents API read | inline `content` only for files up to 1 MB | `read()` in the Worker breaks above 1 MB pretty-printed: about 6,450 rows |
| Worker CPU per request | 10 ms on the free plan | Measured below; this is the real ceiling |
| Phone `localStorage` | about 5 MB per origin | Not close at any option here |
| Page sync payload | whole doc each way | Upload per tap: 65 KB at 500 rows, 224 KB at 2000 |

**Full sync CPU** (read and decode the stored file, parse the POST, merge, prune, re-encode,
commit body), measured on Linux-beast with real rows, median of 100 runs after warm-up:

| Rows | Pretty file | Compact payload | Sync CPU |
|---|---|---|---|
| 500 | 100 KB | 65 KB | 2.2 ms |
| 1000 | 182 KB | 118 KB | 3.3 ms |
| 1500 | about 263 KB | about 171 KB | 4.2 ms |
| 2000 | 344 KB | 224 KB | 5.1 ms |
| 3000 | 507 KB | 330 KB | 7.0 ms |

**Update 2026-12-23**, when the Worker began checking values and skipping saves that change nothing.
Old and new Worker side by side at 2,000 rows, whole request, all CPU the Node process used (so the
numbers are higher than the table's and only good for comparing with each other):

| | Nothing changed (71% of her saves) | One change |
|---|---|---|
| Before | 10.9 ms | 10.9 ms |
| After | 7.1 ms | 11.6 ms |

At her 237 rows of that day: 1.6 ms before, 1.1 ms (nothing changed) and 1.7 ms (one change) after.

Page load: the GET `/progress` response is gzipped by Cloudflare (JSON compresses about 8x), so
2000 rows is about 30 KB on the wire next to the page's 38 KB of HTML. Under 0.1 s on LTE.

## Options

**(a) Raise the cap to 2000.** Two numbers in two files, plus a test that keeps them equal.
- Why 2000: a full Wrapped year at the high-side rate is 720 rows; opening it in January needs
  13 months (780). 2000 holds 33 months at 60 a month, 46 at 43. It keeps sync CPU near 5 ms,
  half the free-plan budget. 3000 would reach 7 ms, too close to 10 for a phone on a slow day.
- Cost: none for the hub or Wrapped (both read the full array, neither slices).
- Downside: it fills again between mid-2029 (60 a month) and spring 2030 (45 a month). That is a dated, known revisit, not a surprise.

**(b) Recent rows in the main record, older years archived** (`history-2026.json` etc. on the
`data` branch, written by the Worker at year rollover).
- Keeps every row forever and keeps the sync payload small.
- Cost: every device's `localStorage` still carries archived rows, and the union merge would pull
  them straight back into the main record, so the merge needs an "archived before" watermark that
  all three merge copies (Worker, page, hub) and `wrapped.js` understand. Wrapped and the monthly
  pace stats would need a second fetch. Four files change shape at once, and the hub copy lives in
  another repo. A lot of risk to solve a problem that is three years away.

**(c) No cap, with paging.** The Worker would serve history in pages; the page and Wrapped fetch
more on demand.
- Cost: the sync model is "whole doc, union merge". Paging breaks that: a device holding page 1
  cannot tell a deleted row from one on page 2. It needs a new protocol and still hits the 1 MB
  Contents API read limit unless history moves out of `progress.json`. Most work, most risk.

## Recommendation: (a), cap 2000

It fixes the real deadline (mid-2027) with a two-number change, keeps every row of 2027 for next
year's Wrapped, and leaves (b) as the known next step when the record nears 1500 rows (about 2029).
No choice here needs Jonny beyond the usual merge go-ahead.

### Safe deploy order

1. **Back up** her history: `git show origin/data:progress.json > ~/backups/steph-tv-tracker/progress-<date>.json`
   (one taken 2026-12-08: `~/backups/steph-tv-tracker/progress-20261208-before-history-cap.json`, chmod 600).
   Every sync is also a commit on `data`, so git history is a second backup.
2. **Deploy the Worker first** (`cd worker && npx wrangler deploy`). The old page still trims its
   own copy to 500, but the Worker's union now keeps the stored rows past 500, so nothing is lost
   while the page catches up.
3. **Then merge the PR** (page goes live on Pages about 30 s later, the pages.dev mirror within 10 min).
   If the page went first instead, the old Worker would trim every sync back to 500: no loss
   compared with today, but no gain either.

### Rollback

`cd worker && npx wrangler rollback` to the previous version, and revert the merge commit on
`main`. History only ever grows under this change, so rolling back loses nothing that exists
today; at worst rows past 500 get trimmed again, and the backup plus `data` branch history hold
them.

### How next year's Wrapped keeps every row

`wrapped.js` merges local and remote history with no cap of its own, so it sees whatever the
record holds. At 2000 rows the record holds all of 2027 (about 540 to 720 rows) with more than a year of
room left, so the 2027 Wrapped is complete whether she opens it in December or January. `history-cap.test.mjs` asserts a full
60-a-month year survives a two-device merge.

### Revisit

When `progress.history.length` passes 1500 (estimate: 2029), build option (b).
