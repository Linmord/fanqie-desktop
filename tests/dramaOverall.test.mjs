import assert from 'node:assert/strict';
import test from 'node:test';

import { dramaOverallPercent } from '../src/services/downloadMetrics.ts';

test('短剧总进度未完成时不提前显示 100%', () => {
  assert.equal(dramaOverallPercent(0, 0, 549), 0);
  assert.equal(dramaOverallPercent(547, 100, 549), 99);
  assert.equal(dramaOverallPercent(548, 100, 549), 99);
  assert.equal(dramaOverallPercent(548, 10, 549), 99);
  assert.equal(dramaOverallPercent(549, 0, 549), 100);
  assert.equal(dramaOverallPercent(0, 0, 0), 0);
});
