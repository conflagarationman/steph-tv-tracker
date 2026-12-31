// scripts/jonny-only-files.sh on made-up commits in a throwaway folder: page changes pass, the protected files stop.
//   node --test jonny-only-files.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, appendFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("scripts/jonny-only-files.sh", import.meta.url));
const FILES = ["index.html", "tonight.js", "shows.json", "family-auth.js", "worker/index.mjs", "worker/merge.mjs",
  ".github/workflows/tests.yml", "scripts/jellyfin-autolog.mjs", "scripts/safety.browser.mjs", "scripts/jonny-only-files.sh",
  "scripts/install-autolog.sh", "scripts/systemd/steph-tv-autolog.timer", "scripts/check-new-seasons.mjs", "tmdb.mjs", "jonny-only-files.test.mjs"];
const dir = mkdtempSync(join(tmpdir(), "jonny-only-"));
test.after(() => rmSync(dir, { recursive: true, force: true }));
const git = (...a) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { cwd: dir, encoding: "utf8" }).trim();
const add = f => appendFileSync(join(dir, f), "// changed\n");
const commit = () => { git("add", "-A"); git("commit", "-qm", "change"); return git("rev-parse", "HEAD"); };

git("init", "-q");
for (const f of FILES) { mkdirSync(join(dir, dirname(f)), { recursive: true }); writeFileSync(join(dir, f), `${f}: some lines\nso a move\ncounts as a move\n`); }
const BASE = commit();
const from = (base, change) => { git("checkout", "-q", "--detach", base); change(); return commit(); };
const check = (base, head) => spawnSync("bash", [SCRIPT, base, head], { cwd: dir, encoding: "utf8" });
const passes = (name, change) => test(name, () => { const r = check(BASE, from(BASE, change)); assert.equal(r.status, 0, r.stdout + r.stderr); });
const stops = (name, file, change) => test(name, () => {
  const r = check(BASE, from(BASE, change)); assert.equal(r.status, 1, r.stdout + r.stderr); assert.ok(r.stdout.includes(`- ${file}`), r.stdout);
});

passes("page files", () => { add("index.html"); add("tonight.js"); });
passes("a new page file", () => writeFileSync(join(dir, "new-card.js"), "x\n"));
passes("a browser check", () => add("scripts/safety.browser.mjs"));
stops("the Worker", "worker/index.mjs", () => add("worker/index.mjs"));
stops("a new file in the Worker", "worker/extra.mjs", () => writeFileSync(join(dir, "worker/extra.mjs"), "x\n"));
stops("moving a Worker file away", "worker/merge.mjs", () => git("mv", "worker/merge.mjs", "merge2.mjs"));
stops("Face ID", "family-auth.js", () => add("family-auth.js"));
stops("deleting her show list", "shows.json", () => git("rm", "-q", "shows.json"));
stops("the workflows", ".github/workflows/tests.yml", () => add(".github/workflows/tests.yml"));
stops("the auto-log", "scripts/jellyfin-autolog.mjs", () => add("scripts/jellyfin-autolog.mjs"));
stops("the auto-log's installer", "scripts/install-autolog.sh", () => add("scripts/install-autolog.sh"));
stops("the auto-log's timer", "scripts/systemd/steph-tv-autolog.timer", () => add("scripts/systemd/steph-tv-autolog.timer"));
stops("the nightly job, which can write to main", "scripts/check-new-seasons.mjs", () => add("scripts/check-new-seasons.mjs"));
stops("the show lookup it shares with the Worker", "tmdb.mjs", () => add("tmdb.mjs"));
stops("this check itself", "scripts/jonny-only-files.sh", () => add("scripts/jonny-only-files.sh"));
stops("this test", "jonny-only-files.test.mjs", () => add("jonny-only-files.test.mjs"));
stops("one protected file among page files", "family-auth.js", () => { add("index.html"); add("family-auth.js"); });
test("a newer Worker change on main isn't blamed on her page change", () => {
  const page = from(BASE, () => add("index.html")), main = from(BASE, () => add("worker/index.mjs"));
  assert.equal(check(main, page).status, 0);
});
test("a commit it can't find is a failure, not a pass", () => assert.notEqual(check(BASE, "0".repeat(40)).status, 0));

test("the workflow can start in a public repo, and takes the script from main", () => {
  const y = readFileSync(new URL(".github/workflows/jonny-only-files.yml", import.meta.url), "utf8").replace(/#.*/g, "");
  assert.match(y, /^  pull_request:$/m); assert.doesNotMatch(y, /pull_request_target/); assert.match(y, /^\s+ref: main\b/m);
});
