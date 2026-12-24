# Progress sync

Backs Steph's progress with durable storage so a Safari data-eviction can't lose it.

Live since July 2026 at `steph-tv-tracker-sync.jonny-wilczynski.workers.dev`. If `SYNC` in
`index.html` were emptied, the page would fall back to local only.

## Why a Worker at all

The page can't commit to GitHub itself. Committing needs a token, and anything the page
holds is public (the site is a public static repo), so a token in the page means anyone
can push to it. The Worker holds the token as a server-side secret; the browser never
sees it.

## How it works

- Every change is written to `localStorage` **first**. Sync is a background copy — she
  never waits on the network, and being offline costs nothing.
- The page POSTs its whole progress doc; the Worker merges it with the stored copy and
  returns the merged truth, which the page adopts. Merge logic lives in exactly one
  place (`merge.mjs`).
- The merge is **union-biased** — where two devices disagree unresolvably, data survives.
  Deletes leave a `{__deleted:true}` tombstone so they don't get resurrected by a merge.
- What a device sends is checked first (`clean.mjs`): a value that isn't what its field is for
  is replaced by the stored one (or dropped), so only numbers can end up in a number field.
  Unknown fields pass through.
- A save that changes nothing is answered without a commit. Opening the page sends her copy
  every time, and before 2026-12-23 that was 71% of all commits here.
- Only a device unlocked with Face ID may write (`auth.mjs`), and the Jellyfin auto-log with its own
  key (`POST /autolog`). Reading needs no sign-in.
- Rate limits (`[[ratelimits]]` in `wrangler.toml`): 60 requests a minute per visitor, and 40
  reads of the stored copy a minute in total, because a read can spend the GitHub token's hourly
  allowance. Over the limit gets a 429. Her saves have their own count. The counts are per
  Cloudflare location and approximate; a missing limiter lets everything through.
- GitHub is asked for the stored copy every time, with the ETag of the last one: an unchanged copy
  comes back as a 304, which doesn't count against that allowance.
- Progress is committed to the **`data` branch, not `main`**. A commit to `main` would
  trigger a GitHub Pages rebuild every time she marks an episode watched.
- Every write is a commit, so the restore path for anything — bug, bad write, vandalism —
  is `git checkout` at any point in history.

## Setup

**1. Create the `data` branch** (once). The Worker writes here; it must exist first:

```bash
git checkout --orphan data
git rm -rf .
echo '{"version":1,"overrides":{},"customShows":{},"history":[],"dismissed":[]}' > progress.json
git add progress.json && git commit -m "Start progress data branch"
git push -u origin data
git checkout main
```

**2. Create a GitHub token.** github.com → Settings → Developer settings → Personal access
tokens → **Fine-grained tokens** → Generate new:
- Repository access: **Only select repositories** → `steph-tv-tracker`
- Permissions → Repository permissions → **Contents: Read and write**
- Nothing else. This token can only touch this one repo's files.

**3. Deploy the Worker:**

```bash
cd worker
npx wrangler login
npx wrangler secret put GITHUB_TOKEN     # paste the token from step 2
npx wrangler secret put SYNC_KEY         # any random string, e.g. `openssl rand -hex 16`
npx wrangler deploy
```

The other secrets (`AUTH_SECRET`, `TMDB_API_KEY`, `AUTOLOG_KEY`) are listed with what they do in
`wrangler.toml`. Undo a deploy with `npx wrangler rollback`.

Note the deployed URL, e.g. `https://steph-tv-tracker-sync.<subdomain>.workers.dev`.

**4. Point the page at it.** In `index.html`, fill in `SYNC`:

```js
const SYNC={ url:'https://steph-tv-tracker-sync.<subdomain>.workers.dev/progress', key:'<the SYNC_KEY>' };
```

Commit and push. Sync is live on her next visit; her existing localStorage is migrated
and uploaded automatically on first load.

**5. Have her Add to Home Screen** (Safari → Share → Add to Home Screen). Standalone web
apps get their own storage container that isn't subject to the 7-day eviction rule. Free,
and it means the local copy is durable too.

## About the sync key

It's in a public page, so it's public. It deters drive-by requests; it does not authenticate
anyone. Writing is what Face ID protects: a save needs a session from a device that holds one of
the family's passkeys (`auth.mjs`, shared byte for byte with game-tracker). The safety net under
that is the git history: anything unwanted is one `git revert` away.

## Tests

```bash
npm test        # merge, clean, index, autolog and auth tests; no network or token needed
```

`index.test.mjs` stubs the GitHub contents API, so the read-merge-write path and its
conflict retry are covered offline.

## Restoring by hand

```bash
git show data:progress.json                  # current
git log --oneline data                       # every sync, in order
git show <sha>:progress.json > progress.json # any past state
```

Or `GET <worker-url>/progress` with the `X-Sync-Key` header.
