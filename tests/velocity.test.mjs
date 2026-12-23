import assert from 'node:assert/strict';
import test from 'node:test';
// 覆盖 velocity.ts 纯函数：倍率/估速/惯性衰减/滚轮增量

import {
  ACCEL,
  accelMult,
  applyAccelDelta,
  decayVelocity,
  estimateVelocity,
  momentumEntryVelocity,
  momentumStep,
  pruneSamples,
  wheelDelta,
  wheelExtraSteps,
} from '../src/components/Reader/velocity.ts';

// 速度曲线与惯性衰减单测：慢速精确、快速封顶、触控板/整页不被截断

// 倍率断言：慢速恒 1、超速钳上限、方向无关
test('倍率：慢速 1、快速升到上限、超速钳住、方向无关', () => {
  assert.equal(accelMult(0), 1);
  assert.equal(accelMult(200), 1);
  assert.equal(accelMult(ACCEL.SLOW_PX_S), 1);
  const mid = accelMult((ACCEL.SLOW_PX_S + ACCEL.FULL_PX_S) / 2);
  assert.ok(mid > 1 && mid < ACCEL.MAX_MULT, `中段倍率应在 1..${ACCEL.MAX_MULT} 之间，实际 ${mid}`); // 中段线性过渡
  assert.equal(accelMult(ACCEL.FULL_PX_S), ACCEL.MAX_MULT);
  assert.equal(accelMult(99999), ACCEL.MAX_MULT);
  assert.equal(accelMult(-3000), ACCEL.MAX_MULT);
  assert.equal(accelMult(Number.NaN), 1); // NaN 回退到慢速倍率
});

// 保险丝断言：超速再大也封顶
test('绝不能无限加速：一帧步长有保险丝', () => {
  const big = applyAccelDelta(100, 30000, 300);
  assert.equal(big, 300);
  const small = applyAccelDelta(10, 0, 300);
  assert.equal(small, 10); // 慢速增量原样
  const boosted = applyAccelDelta(100, 3000, 100000);
  assert.ok(Math.abs(boosted - 100 * ACCEL.MAX_MULT) < 1e-9); // 满速时恰好放大到上限倍率
  assert.equal(applyAccelDelta(0, 5000), 0); // 零增量恒零，不凭空滚动
});

// 近窗口估速断言：快甩远大于慢拖、窗口外样本不参与
test('近窗口估速：快甩比慢拖大、窗口外样本不算、单点/短时差归零', () => {
  const slow = [
    { t: 0, y: 0 },
    { t: 100, y: 20 },
  ];
  const fast = [
    { t: 0, y: 0 },
    { t: 50, y: 300 },
  ];
  assert.ok(Math.abs(estimateVelocity(fast)) > Math.abs(estimateVelocity(slow))); // 快甩速度量级远大于慢拖
  assert.equal(estimateVelocity([{ t: 0, y: 0 }]), 0); // 单点无速度
  assert.equal(estimateVelocity([{ t: 0, y: 0 }, { t: 2, y: 500 }]), 0); // 2ms 时差视为噪声归零
  const old = [
    { t: 0, y: 0 },
    { t: 10, y: 10 },
    { t: 5000, y: 20 },
    { t: 5010, y: 30 },
  ];
  const pruned = pruneSamples(old, 5010);
  assert.equal(pruned.length, 2); // 窗口外旧样本被剪掉
  assert.ok(Math.abs(estimateVelocity(pruned, 5010) - 1000) < 1e-9); // 剪后斜率 1000px/s
});

// 惯性衰减断言：逐帧变小、低速硬停
test('惯性衰减：逐帧变小、低速停、松手太慢不进惯性', () => {
  let v = 2000;
  const steps = [];
  for (let i = 0; i < 30; i++) {
    const r = momentumStep(v, 16.7);
    steps.push(r.step);
    v = r.nextVel;
    if (r.stopped) break;
  }
  assert.ok(steps[0] > 20); // 首帧步长合理，不是一帧跳到底
  assert.ok(steps.some((s) => Math.abs(s) < steps[0]));
  assert.ok(decayVelocity(1000, 110) < 600 && decayVelocity(1000, 110) > 300); // 半衰后约一半
  const zeroDt = momentumStep(1200, 0);
  assert.equal(zeroDt.step, 0); // 零时长帧不移动
  assert.equal(zeroDt.stopped, false); // 也不提前停机
  assert.equal(zeroDt.nextVel, 1200);
  assert.equal(momentumEntryVelocity(200), 0); // 慢速松手不进惯性
  assert.equal(momentumEntryVelocity(2000, 200), 0); // 末次移动太久远，尾速不可信
  assert.ok(momentumEntryVelocity(2000, 10) !== 0);
  assert.equal(momentumEntryVelocity(-2000, 10), -2000); // 反向松手同样进入惯性
  assert.equal(momentumEntryVelocity(99999, 10), ACCEL.FULL_PX_S); // 入口速度钳到满加速阈
  assert.equal(momentumEntryVelocity(-99999, 10), -ACCEL.FULL_PX_S);
});

// 滚轮增量断言：整页大步不截断、慢速原样
test('滚轮追踪：慢速 0 步、快速有限步、整页增量不截断', () => {
  assert.equal(wheelExtraSteps(100), 0); // 慢速滚轮不加步
  assert.ok(wheelExtraSteps(3000) <= ACCEL.MAX_WHEEL_STEPS);
  assert.ok(wheelExtraSteps(3000) >= 1); // 快速滚轮至少多走一步（备查步数路）
  const page = wheelDelta(800, 3000);
  assert.ok(page >= 800, '整页增量至少原样'); // 整页大步不截断
  assert.ok(page <= 800 * ACCEL.MAX_MULT + 1e-9);
  const tiny = wheelDelta(30, 100);
  assert.equal(tiny, 30); // 慢速小增量原样
  assert.equal(wheelDelta(-30, 100), -30); // 反向慢速对称
  const pageUp = wheelDelta(-800, 3000);
  assert.ok(pageUp <= -800 && pageUp >= -800 * ACCEL.MAX_MULT - 1e-9); // 反向整页同样放大不越上限
});
// 覆盖：慢速精确、快速封顶、衰减停机、整页不截断；DOM 接线靠 typecheck + 真机手测


