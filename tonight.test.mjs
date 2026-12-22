import { test } from 'node:test';
import assert from 'node:assert/strict';
import Tonight from './tonight.js';

test('look: the link wins, then the saved choice, then the default', () => {
  assert.equal(Tonight.pickLook('?look=classic', 'tonight'), 'classic');
  assert.equal(Tonight.pickLook('', 'classic'), 'classic');
  assert.equal(Tonight.pickLook('', 'tonight', 'classic'), 'classic');   // the everyone switch beats a saved choice
  assert.equal(Tonight.pickLook('?look=nope', 'junk'), Tonight.DEFAULT_LOOK);
});
test('night is 9 PM to 5 AM', () => {
  assert.deepEqual([20, 21, 0, 4, 5, 12].map(Tonight.isNight), [false, true, true, true, false, false]);
});
test('the deck holds still: places kept, new shows join the end, the size is respected', () => {
  const no = () => false;
  assert.deepEqual(Tonight.settle([], [1, 2, 3], no, 2), [1, 2]);
  assert.deepEqual(Tonight.settle([1, 2], [2, 1, 3], no, 3), [1, 2, 3]);
  assert.deepEqual(Tonight.settle([1, 2, 3], [3, 4], id => id === 1, 3), [1, 3, 4]);
  assert.deepEqual(Tonight.settle([1, 2], [3, 4, 5], () => true, 2), [1, 2, 3, 4]);   // shows only kept don't crowd out ready ones
});
test('a season ends only at a known count with nothing later in it still to air', () => {
  assert.equal(Tonight.endsSeason({ 2: 10 }, 2, 10, null), true);
  assert.equal(Tonight.endsSeason({ 2: 10 }, 2, 9, null), false);
  assert.equal(Tonight.endsSeason({ 2: 10 }, 2, 10, { season: 2, ep: 11 }), false);
  assert.equal(Tonight.endsSeason(undefined, 2, 10, null), false);
});
test('past a stale episode count is not another finale', () => {
  assert.equal(Tonight.endsSeason({ 2: 10 }, 2, 11, null), false);
});
test('the badge needs something ahead of her that aired in the last week', () => {
  const g = { season: 2, ep: 3 }, on = (season, ep, airDate) => Tonight.badge({ season, ep, airDate }, g, '2026-12-22');
  assert.equal(on(2, 4, '2026-12-22'), 'New today');
  assert.equal(on(2, 4, '2026-12-21'), 'New yesterday');
  assert.equal(on(2, 5, '2026-12-16'), 'New this week');
  assert.equal(on(3, 1, '2026-12-20'), 'New season');
  assert.equal(on(3, 2, '2026-12-20'), 'New season');   // a two-episode premiere
  for (const bad of [20261220, {}, 'soon', null]) assert.equal(on(3, 1, bad), '');
  assert.equal(on(2, 3, '2026-12-22'), '');
  assert.equal(on(2, 9, '2026-12-01'), '');
  assert.equal(on(2, 9, '2026-12-30'), '');
  assert.equal(Tonight.badge(null, g, '2026-12-22'), '');
});
