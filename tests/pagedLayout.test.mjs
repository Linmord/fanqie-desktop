import assert from 'node:assert/strict';
import test from 'node:test';

import { computePagedLayout } from '../src/components/Reader/pagedLayout.ts';

test('全屏翻页固定双页，放不下时收窄单页', () => {
  const medium = computePagedLayout(900, 720, true);
  assert.equal(medium.spread, 2);
  assert.equal(medium.pageW, 370);
  assert.equal(medium.viewW, 804);
  assert.equal(medium.step, 868);

  const narrow = computePagedLayout(600, 720, true);
  assert.equal(narrow.spread, 2);
  assert.equal(narrow.pageW, 240);
  assert.equal(narrow.viewW, 544);
});

test('非全屏沿用宽屏双页阈值与设置宽度上限', () => {
  const wide = computePagedLayout(1400, 720, false);
  assert.equal(wide.spread, 2);
  assert.equal(wide.pageW, 620);
  assert.equal(wide.viewW, 1304);

  const medium = computePagedLayout(900, 720, false);
  assert.equal(medium.spread, 1);
  assert.equal(medium.pageW, 656);
  assert.equal(medium.viewW, 656);

  const huge = computePagedLayout(1600, 900, false);
  assert.equal(huge.spread, 2);
  assert.equal(huge.pageW, 720);
});

test('非法宽度与设置回退到安全值', () => {
  const fallback = computePagedLayout(Number.NaN, 0, false);
  assert.equal(fallback.spread, 1);
  assert.equal(fallback.pageW, 240);
  assert.equal(fallback.viewW, 240);
});
