import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildPipSnapshotLabel,
  clampPipRate,
  clampPipRect,
  defaultPipSize,
  inPagePipSizeForViewport,
  isCurrentPipSeq,
  nextPipSeq,
  resizePipFromCorner,
} from '../src/services/dramaPipLogic.ts';

test('倍速统一钳到 [0.5, 3]', () => {
  assert.equal(clampPipRate(0.2), 0.5);
  assert.equal(clampPipRate(5), 3);
  assert.equal(clampPipRate(1.5), 1.5);
  assert.equal(clampPipRate('x'), 1);
});

test('序号仲裁：每次激活递增，旧序号失效', () => {
  assert.equal(nextPipSeq(0), 1);
  assert.equal(nextPipSeq(3), 4);
  assert.equal(nextPipSeq(-1), 1);
  assert.equal(isCurrentPipSeq(4, 4), true);
  assert.equal(isCurrentPipSeq(3, 4), false);
  assert.equal(isCurrentPipSeq(0, 0), false);
});

test('四角缩放固定宽高比并钳最小尺寸', () => {
  const start = { left: 100, top: 100, width: 480, height: 270 };
  // se 向右下拖到 580x390 附近：按 16:9 取主导边
  const se = resizePipFromCorner({
    corner: 'se', start, pointer: { x: 580, y: 390 },
    viewport: { width: 1280, height: 720 }, ratio: 16 / 9,
  });
  assert.equal(se.left, 100);
  assert.equal(se.top, 100);
  assert.ok(Math.abs(se.width / se.height - 16 / 9) < 0.02, `比例 ${se.width / se.height}`);
  // nw 向左上拖：锚点在右下角，left/top 随新尺寸反推，右下角不变
  const nw = resizePipFromCorner({
    corner: 'nw', start, pointer: { x: 40, y: 60 },
    viewport: { width: 1280, height: 720 }, ratio: 16 / 9,
  });
  assert.equal(nw.left + nw.width, start.left + start.width);
  assert.equal(nw.top + nw.height, start.top + start.height);
  assert.ok(Math.abs(nw.width / nw.height - 16 / 9) < 0.02);
  // 拖到极小也不小于最小尺寸
  const tiny = resizePipFromCorner({
    corner: 'se', start, pointer: { x: 110, y: 110 },
    viewport: { width: 1280, height: 720 }, ratio: 16 / 9,
  });
  assert.ok(tiny.width >= 168 && tiny.height >= 96, `${tiny.width}x${tiny.height}`);
});

test('四角缩放不越出视口', () => {
  const start = { left: 600, top: 400, width: 480, height: 270 };
  const big = resizePipFromCorner({
    corner: 'se', start, pointer: { x: 5000, y: 5000 },
    viewport: { width: 1024, height: 640 }, ratio: 16 / 9,
  });
  assert.ok(big.left >= 0 && big.top >= 0);
  assert.ok(big.left + big.width <= 1024 + 1 && big.top + big.height <= 640 + 1, JSON.stringify(big));
  // ne 角：锚点在左下，拖到右上越界时整块钳回视口
  const ne = resizePipFromCorner({
    corner: 'ne', start, pointer: { x: 5000, y: -100 },
    viewport: { width: 1024, height: 640 }, ratio: 16 / 9,
  });
  assert.ok(ne.left >= 0 && ne.top >= 0 && ne.left + ne.width <= 1024 + 1 && ne.top + ne.height <= 640 + 1, JSON.stringify(ne));
});

test('clampPipRect 把越界矩形平移回视口并保持尺寸', () => {
  const out = clampPipRect({ left: 2000, top: -50, width: 400, height: 225 }, { width: 1280, height: 720 });
  assert.equal(out.left, 880);
  assert.equal(out.top, 0);
  assert.equal(out.width, 400);
  assert.equal(out.height, 225);
});

test('页内浮窗窄屏自动缩小，给右侧切集条留空', () => {
  const wide = inPagePipSizeForViewport({ viewportWidth: 1440, viewportHeight: 900, ratio: 16 / 9 });
  assert.ok(wide.width <= 560 && wide.height <= 560);
  assert.ok(Math.abs(wide.width / wide.height - 16 / 9) < 0.05);
  const narrow = inPagePipSizeForViewport({ viewportWidth: 480, viewportHeight: 800, ratio: 9 / 16 });
  assert.ok(narrow.width <= 480 * 0.44 + 2, `窄屏浮窗宽 ${narrow.width} 应 <= 视口 44%`);
  const portrait = inPagePipSizeForViewport({ viewportWidth: 400, viewportHeight: 700, ratio: 9 / 16 });
  // 400px 视口下 44% 是 176px，小于上限计算时的最小宽钳制，最终宽度可能落在最小宽附近，不超视口即可。
  assert.ok(portrait.width <= 400, `400px 窄屏竖屏浮窗宽 ${portrait.width} 应不超视口`);
  assert.ok(Math.abs(portrait.width / portrait.height - 9 / 16) < 0.05, `竖屏比例 ${portrait.width / portrait.height}`);
});

test('默认画中画尺寸按视口钳制', () => {
  const small = defaultPipSize({ viewportWidth: 640, viewportHeight: 480, ratio: 21 / 9 });
  assert.ok(small.width <= 640 && small.height <= 480);
  const big = defaultPipSize({ viewportWidth: 1920, viewportHeight: 1080, ratio: 16 / 9 });
  assert.equal(big.width, 480);
  assert.equal(big.height, 270);
});

test('快照标签带剧名与集数', () => {
  assert.equal(buildPipSnapshotLabel({ title: '某剧', index: 3 }), '某剧 · 第 3 集');
  assert.equal(buildPipSnapshotLabel({ title: '', index: 0 }), '短剧');
});
