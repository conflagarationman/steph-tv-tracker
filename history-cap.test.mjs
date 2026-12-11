// The history cap lives in two places that can't share code: worker/merge.mjs (the Worker) and
// index.html (no build step). If they disagree, the smaller one silently wins on every sync, so
// this pins them together. Also checks the cap keeps a full year of history at her measured pace
// with room to spare (docs/history-limit-plan.md). Offline: reads local files only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { HISTORY_CAP, merge } from './worker/merge.mjs';

const html = fs.readFileSync(new URL('./index.html', import.meta.url), 'utf8');

test('index.html and the Worker use the same history cap', () => {
  const m = html.match(/const HISTORY_CAP=(\d+);/);
  assert.ok(m, 'index.html defines HISTORY_CAP');
  assert.equal(Number(m[1]), HISTORY_CAP);
});

test('index.html has no leftover hard-coded history slice', () => {
  assert.ok(!/progress\.history=\[[^\]]*\]\.slice\(0,\d+\)/.test(html), 'history slices use HISTORY_CAP');
});

test('the cap holds two full years at a high-side 60 rows a month', () => {
  assert.ok(HISTORY_CAP >= 24 * 60, `cap ${HISTORY_CAP} < ${24 * 60}`);
});

test('a whole calendar year survives the merge, so Wrapped sees every row', () => {
  // 2027 at 60 rows a month, plus the last 600 rows of 2026, arriving from two devices.
  const at = (y, i) => new Date(Date.UTC(y, 0, 1) + i * 12 * 3600e3).toISOString();
  const y2026 = Array.from({ length: 600 }, (_, i) => ({ id: 1, at: at(2026, i) }));
  const y2027 = Array.from({ length: 720 }, (_, i) => ({ id: 2, at: at(2027, i) }));
  const m = merge({ history: y2027.slice(0, 400).concat(y2026) }, { history: y2027.slice(300) });
  assert.equal(m.history.filter((h) => h.id === 2).length, 720);
  assert.equal(m.history.length, 1320);
});
