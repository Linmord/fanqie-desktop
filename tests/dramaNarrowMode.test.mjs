import assert from 'node:assert/strict';
import test from 'node:test';

import {
  DRAMA_DRAG_ACTIVATION_PX,
  DRAMA_DRAG_DAMP_MIN_RATIO,
  DRAMA_DRAG_MAX_FOLLOW_RATIO,
  DRAMA_DRAG_SWITCH_THRESHOLD_PX,
  DRAMA_NARROW_MAX_WIDTH,
  dramaDragDampRatio,
  dramaDragDirection,
  dramaDragFollowOffset,
  dramaDragIsVerticalIntent,
  dramaRailStaysVisible,
  isDramaNarrowWidth,
  resolveDramaFullscreen,
} from '../src/services/dramaNarrowMode.ts';

test('narrow threshold follows the existing 760px theater breakpoint', () => {
  assert.equal(DRAMA_NARROW_MAX_WIDTH, 760);
  assert.equal(isDramaNarrowWidth(759), true);
  assert.equal(isDramaNarrowWidth(760), true);
  assert.equal(isDramaNarrowWidth(761), false);
  assert.equal(isDramaNarrowWidth(0), false);
  assert.equal(isDramaNarrowWidth(Number.NaN), false);
});

test('drag direction: pull up is next, pull down is prev', () => {
  assert.equal(dramaDragDirection(-120, 0), 'next');
  assert.equal(dramaDragDirection(120, 0), 'prev');
  assert.equal(dramaDragDirection(Number.NaN, 0), null);
  assert.equal(dramaDragDirection(-120, Number.POSITIVE_INFINITY), null);
});

test('drag below threshold does not switch', () => {
  assert.equal(dramaDragDirection(-(DRAMA_DRAG_SWITCH_THRESHOLD_PX - 1), 0), null);
  assert.equal(dramaDragDirection(DRAMA_DRAG_SWITCH_THRESHOLD_PX - 1, 0), null);
  assert.equal(dramaDragDirection(0, 0), null);
});

test('drag exactly at threshold switches', () => {
  assert.equal(dramaDragDirection(-DRAMA_DRAG_SWITCH_THRESHOLD_PX, 0), 'next');
  assert.equal(dramaDragDirection(DRAMA_DRAG_SWITCH_THRESHOLD_PX, 0), 'prev');
});

test('diagonal drags are not treated as episode switches', () => {
  // mostly horizontal: |dy| must exceed |dx| * ratio
  assert.equal(dramaDragDirection(-80, 80), null);
  // |dy| == |dx| * ratio is not strictly greater, so null
  assert.equal(dramaDragDirection(90, 60), null);
  // clearly vertical
  assert.equal(dramaDragDirection(120, 60), 'prev');
});

test('vertical intent activates follow only past activation px and vertical dominance', () => {
  assert.equal(dramaDragIsVerticalIntent(DRAMA_DRAG_ACTIVATION_PX, 0), true);
  assert.equal(dramaDragIsVerticalIntent(DRAMA_DRAG_ACTIVATION_PX - 1, 0), false);
  assert.equal(dramaDragIsVerticalIntent(40, 40), false);
  assert.equal(dramaDragIsVerticalIntent(-40, 10), true);
});

test('damping ramps smoothly from min ratio to full follow at the threshold', () => {
  assert.equal(dramaDragDampRatio(0), DRAMA_DRAG_DAMP_MIN_RATIO);
  assert.equal(dramaDragDampRatio(DRAMA_DRAG_SWITCH_THRESHOLD_PX), 1);
  assert.equal(dramaDragDampRatio(DRAMA_DRAG_SWITCH_THRESHOLD_PX * 4), 1);
  const mid = dramaDragDampRatio(DRAMA_DRAG_SWITCH_THRESHOLD_PX / 2);
  assert.ok(mid > DRAMA_DRAG_DAMP_MIN_RATIO && mid < 1, `mid ratio ${mid}`);
  assert.equal(dramaDragDampRatio(40), dramaDragDampRatio(-40));
});

test('follow offset is damped below threshold and clamped to host ratio', () => {
  const host = 800;
  const ratioAt40 = dramaDragDampRatio(-40);
  assert.ok(Math.abs(dramaDragFollowOffset(-40, host) - -40 * ratioAt40) < 1e-9);
  // 过阈值后 1:1 跟手；阻尼在阈值处已接近 1，跨阈值不会跳一大段
  const atThreshold = dramaDragFollowOffset(-DRAMA_DRAG_SWITCH_THRESHOLD_PX, host);
  assert.equal(atThreshold, -DRAMA_DRAG_SWITCH_THRESHOLD_PX);
  const justBefore = dramaDragFollowOffset(-(DRAMA_DRAG_SWITCH_THRESHOLD_PX - 1), host);
  assert.ok(Math.abs(atThreshold - justBefore) < 2, `${atThreshold} vs ${justBefore}`);
  assert.equal(dramaDragFollowOffset(-200, host), -200);
  assert.equal(dramaDragFollowOffset(-10000, host), -(host * DRAMA_DRAG_MAX_FOLLOW_RATIO));
  assert.equal(dramaDragFollowOffset(10000, host), host * DRAMA_DRAG_MAX_FOLLOW_RATIO);
  assert.equal(dramaDragFollowOffset(100, 0), 0);
});

test('effective fullscreen: manual player fullscreen wins over narrow mode', () => {
  assert.deepEqual(
    resolveDramaFullscreen({ manualFullscreen: true, manualInPageFullscreen: false, narrowMode: true }),
    { fullscreen: true, inPageFullscreen: false, playerFullscreen: true },
  );
});

test('effective fullscreen: manual in-page fullscreen wins', () => {
  assert.deepEqual(
    resolveDramaFullscreen({ manualFullscreen: true, manualInPageFullscreen: true, narrowMode: false }),
    { fullscreen: true, inPageFullscreen: true, playerFullscreen: false },
  );
});

test('effective fullscreen: narrow width auto-enters in-page fullscreen', () => {
  assert.deepEqual(
    resolveDramaFullscreen({ manualFullscreen: false, manualInPageFullscreen: false, narrowMode: true }),
    { fullscreen: true, inPageFullscreen: true, playerFullscreen: false },
  );
});

test('effective fullscreen: wide and not manual means normal theater', () => {
  assert.deepEqual(
    resolveDramaFullscreen({ manualFullscreen: false, manualInPageFullscreen: false, narrowMode: false }),
    { fullscreen: false, inPageFullscreen: false, playerFullscreen: false },
  );
});

test('effective fullscreen: suppressed narrow mode stays theater (manual exit respected)', () => {
  assert.deepEqual(
    resolveDramaFullscreen({ manualFullscreen: false, manualInPageFullscreen: false, narrowMode: false }),
    { fullscreen: false, inPageFullscreen: false, playerFullscreen: false },
  );
});

test('rail stays visible only in fullscreen modes', () => {
  assert.equal(dramaRailStaysVisible({ fullscreen: true, inPageFullscreen: true, playerFullscreen: false }), true);
  assert.equal(dramaRailStaysVisible({ fullscreen: true, inPageFullscreen: false, playerFullscreen: true }), true);
  assert.equal(dramaRailStaysVisible({ fullscreen: false, inPageFullscreen: false, playerFullscreen: false }), false);
});
