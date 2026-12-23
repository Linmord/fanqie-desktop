import assert from 'node:assert/strict';
import test from 'node:test';
// 覆盖 velocity.ts 纯函数：倍率曲线/估速/惯性衰减/滚轮速度累积/触控板判别/滚轮增量
// 曲线为 Item 46 新档：门槛 100px/s、满速 1500px/s、幂次 2.0、上限 12×；惯性入口 9000px/s、半衰 190ms、单帧 200px

import {
  ACCEL,
  accelMult,
  applyAccelDelta,
  decayVelocity,
  estimateVelocity,
  isTrackpadGesture,
  momentumEntryVelocity,
  momentumStep,
  pruneSamples,
  wheelDelta,
  wheelExtraSteps,
  wheelVelocityStep,
} from '../src/components/Reader/velocity.ts';

// 速度曲线与惯性衰减单测：慢速精确、快速封顶、触控板放行、整页不被截断

// 惯性滑行距离模拟：等效 60fps（每帧 16.7ms），跑到自然停住或 MAX_MOMENTUM_MS 为止
function simulateGlide(entryVel, dtMs = 16.7) {
  let v = entryVel;
  let dist = 0;
  let ms = 0;
  let frames = 0;
  let maxStep = 0;
  while (ms < ACCEL.MAX_MOMENTUM_MS && frames < 1000) {
    const r = momentumStep(v, dtMs);
    maxStep = Math.max(maxStep, Math.abs(r.step));
    dist += Math.abs(r.step);
    v = r.nextVel;
    ms += dtMs;
    frames++;
    if (r.stopped) break;
  }
  return { dist, ms, frames, maxStep };
}

// 倍率断言：慢速严格 1、幂曲线中段缓升、满速钳上限、方向无关
test('倍率：慢速严格 1×、快速按幂曲线升到上限、超速钳住、方向无关', () => {
  // 参数档位：新曲线必须真的比上一档猛（防止改回去）
  assert.equal(ACCEL.SLOW_PX_S, 100); // 门槛降到 100
  assert.equal(ACCEL.FULL_PX_S, 1500); // 满速降到 1500
  assert.equal(ACCEL.CURVE_POWER, 2.0); // 幂次抬到 2.0
  assert.equal(ACCEL.MAX_MULT, 12); // 上限抬到 12×，落在 10–15× 区间
  assert.ok(ACCEL.MAX_MULT >= 10 && ACCEL.MAX_MULT <= 15);

  assert.equal(accelMult(0), 1);
  assert.equal(accelMult(50), 1);
  assert.equal(accelMult(ACCEL.SLOW_PX_S), 1); // 门槛处仍严格 1×（含等号）
  assert.equal(accelMult(ACCEL.SLOW_PX_S - 1), 1); // 低于门槛不许加速
  assert.equal(accelMult(-ACCEL.SLOW_PX_S), 1);

  const quarter = accelMult(ACCEL.SLOW_PX_S + (ACCEL.FULL_PX_S - ACCEL.SLOW_PX_S) * 0.25);
  const half = accelMult((ACCEL.SLOW_PX_S + ACCEL.FULL_PX_S) / 2);
  const threeQuarter = accelMult(ACCEL.SLOW_PX_S + (ACCEL.FULL_PX_S - ACCEL.SLOW_PX_S) * 0.75);
  assert.ok(quarter > 1 && quarter < half, `25% 处应刚过 1×，实际 ${quarter}`); // 幂曲线低段缓升
  assert.ok(half > quarter && half < threeQuarter, '倍率随速度单调增');
  assert.ok(threeQuarter < ACCEL.MAX_MULT, '未到满速不提前封顶');
  // 幂次 >1 时，中段倍率应明显低于同位置线性插值（慢滚不突兀，高速才陡增）
  const linearHalf = 1 + (ACCEL.MAX_MULT - 1) / 2;
  assert.ok(half < linearHalf, `幂曲线中段应低于线性，实际 ${half} vs ${linearHalf}`);

  assert.equal(accelMult(ACCEL.FULL_PX_S), ACCEL.MAX_MULT);
  assert.equal(accelMult(99999), ACCEL.MAX_MULT);
  assert.equal(accelMult(-99999), ACCEL.MAX_MULT);
  assert.equal(accelMult(Number.NaN), 1); // NaN 回退到慢速倍率
});

// 新曲线梯度：低中速温和、快拨陡升（同一档内倍率涨得越来越快）
test('新曲线梯度：400px/s 仅 1.5×、1200px/s 已近 8×、1500px/s 顶 12×', () => {
  // 400px/s 属“稍微快一点”的拨动，只该微微加速，不能一拨就飞
  const gently = accelMult(400);
  assert.ok(gently > 1 && gently < 1.7, `400px/s 应温和，实际 ${gently}`);
  // 800px/s（约 8 格/秒）仍在中段，低于线性插值（幂次 2.0 的柔起步）
  const mid = accelMult(800);
  assert.ok(mid > gently && mid < 1 + (ACCEL.MAX_MULT - 1) / 2, `800px/s 应低于线性中值，实际 ${mid}`);
  // 1200px/s 已接近上限：快拨就该明显快
  const quick = accelMult(1200);
  assert.ok(quick > mid * 1.8 && quick < ACCEL.MAX_MULT, `1200px/s 应陡升，实际 ${quick}`);
  assert.equal(accelMult(1500), ACCEL.MAX_MULT);
});

// 保险丝断言：超速再大也封顶
test('绝不能无限加速：一帧步长有保险丝', () => {
  const big = applyAccelDelta(100, 30000, 300);
  assert.equal(big, 300);
  const small = applyAccelDelta(10, 0, 300);
  assert.equal(small, 10); // 慢速增量原样
  const boosted = applyAccelDelta(100, ACCEL.FULL_PX_S, 100000);
  assert.ok(Math.abs(boosted - 100 * ACCEL.MAX_MULT) < 1e-9); // 满速时恰好放大到上限倍率
  assert.equal(applyAccelDelta(0, 5000), 0); // 零增量恒零，不凭空滚动
  assert.equal(applyAccelDelta(Number.NaN, 5000, 300), 0); // 非有限增量不污染滚动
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

// 惯性衰减断言：半衰 190ms、逐帧变小、低速硬停、入口速度随甩幅增大并封顶
test('惯性：半衰 190ms、逐帧变小、低速停、入口速度随甩幅增大并封顶', () => {
  let v = 2000;
  const steps = [];
  for (let i = 0; i < 30; i++) {
    const r = momentumStep(v, 16.7);
    steps.push(r.step);
    v = r.nextVel;
    if (r.stopped) break;
  }
  assert.ok(steps[0] > 20); // 首帧步长合理，不是一帧跳到底
  assert.ok(steps.every((s) => Math.abs(s) <= ACCEL.MAX_FRAME_STEP_PX)); // 单帧保险丝
  assert.ok(steps.some((s) => Math.abs(s) < steps[0]));
  assert.equal(ACCEL.MOMENTUM_HALF_LIFE_MS, 190); // 半衰放长到 190ms
  assert.equal(ACCEL.MAX_FRAME_STEP_PX, 200); // 单帧上限抬到 200px
  assert.ok(ACCEL.MOMENTUM_MAX_PX_S >= 9000); // 入口初速上限 ≥9000px/s
  assert.ok(Math.abs(decayVelocity(1000, ACCEL.MOMENTUM_HALF_LIFE_MS) - 500) < 1e-9); // 半衰点正好一半
  assert.ok(decayVelocity(1000, 140) > 550); // 旧 140ms 处已过 60%（新半衰更长，尾更长）
  const zeroDt = momentumStep(1200, 0);
  assert.equal(zeroDt.step, 0); // 零时长帧不移动
  assert.equal(zeroDt.stopped, false); // 也不提前停机
  assert.equal(zeroDt.nextVel, 1200);

  assert.equal(momentumEntryVelocity(200), 0); // 慢速松手不进惯性
  assert.equal(momentumEntryVelocity(ACCEL.MOMENTUM_MIN_PX_S - 1), 0);
  assert.equal(momentumEntryVelocity(ACCEL.MOMENTUM_MIN_PX_S, 10), ACCEL.MOMENTUM_MIN_PX_S);
  assert.equal(momentumEntryVelocity(2000, 200), 0); // 末次移动太久远，尾速不可信
  assert.ok(momentumEntryVelocity(2000, 10) !== 0);
  assert.equal(momentumEntryVelocity(-2000, 10), -2000); // 反向松手同样进入惯性
  assert.equal(momentumEntryVelocity(99999, 10), ACCEL.MOMENTUM_MAX_PX_S); // 入口速度钳到上限
  assert.equal(momentumEntryVelocity(-99999, 10), -ACCEL.MOMENTUM_MAX_PX_S);
  // 甩动越大初速越大，但到上限后不再增长
  assert.ok(momentumEntryVelocity(1500, 10) < momentumEntryVelocity(3000, 10));
  assert.equal(momentumEntryVelocity(3000, 10), 3000);
});

// 惯性滑行距离：2000/4500/9000px/s 三档分别约半屏、一屏多、两屏半（按 900px 视口估）
test('惯性滑行距离：2000≈半屏、4500≈一屏多、9000≈两屏半，且逐档递增不跳帧', () => {
  const slow = simulateGlide(2000);
  const mid = simulateGlide(4500);
  const fast = simulateGlide(9000);

  assert.ok(slow.dist > 400 && slow.dist < 650, `2000px/s 应滑约半屏，实际 ${slow.dist}`);
  assert.ok(mid.dist > 900 && mid.dist < 1400, `4500px/s 应滑一屏多，实际 ${mid.dist}`);
  assert.ok(fast.dist > 1800 && fast.dist < 3000, `9000px/s 应滑两屏多，实际 ${fast.dist}`);
  assert.ok(slow.dist < mid.dist && mid.dist < fast.dist, '初速越大滑得越远');
  assert.ok(fast.dist > slow.dist * 3, '甩得狠要明显比普通拖动滑得远');
  assert.ok(mid.dist > 900 && fast.dist > 900, '一甩至少过半屏到一屏'); // 900px 视口一屏

  // 平滑不跳帧：单帧步长不超保险丝，且 9000px/s 在 60fps 下不被保险丝截断
  for (const r of [slow, mid, fast]) {
    assert.ok(r.maxStep <= ACCEL.MAX_FRAME_STEP_PX, `单帧步长 ${r.maxStep} 超保险丝`);
    assert.ok(r.ms < ACCEL.MAX_MOMENTUM_MS, `滑行 ${r.ms}ms 被 MAX_MOMENTUM_MS 提前截断`);
    assert.ok(r.frames > 30, '长尾足够，不是戛然而止');
  }
  assert.ok(fast.maxStep < ACCEL.MAX_FRAME_STEP_PX, '60fps 下 9000px/s 不该撞单帧保险丝');
  assert.ok(fast.maxStep > 100, '快甩首帧要有明显位移（约 140px 量级）');
});

// 滚轮速度累积：首拍/慢拨 1×，连续快拨累积到上限，反向重新累积
test('滚轮估速：首拍不加成、慢拨重置、连续快拨累积到上限、反向重新累积', () => {
  assert.equal(wheelVelocityStep(0, Number.POSITIVE_INFINITY, 100), 0); // 首个事件没有间隔参照
  assert.equal(wheelVelocityStep(3000, ACCEL.WHEEL_IDLE_RESET_MS, 100), 0); // 停顿超过 180ms 从 1× 重启
  assert.equal(wheelVelocityStep(0, 400, 100), 0); // 慢拨（4 格/秒以下）不加成

  let vel = 0;
  const seen = [];
  for (let i = 0; i < 8; i++) {
    vel = wheelVelocityStep(vel, 32, 100); // 32ms 一格 ≈ 31 格/秒的快拨
    seen.push(vel);
    assert.ok(Math.abs(vel) <= ACCEL.WHEEL_MAX_VEL_PX_S);
  }
  assert.ok(seen[0] > 0 && seen[0] < seen[1], '连续快拨应逐拍累积');
  assert.ok(vel > ACCEL.FULL_PX_S, `累积速度应能超过满加速阈，实际 ${vel}`);
  assert.equal(accelMult(vel), ACCEL.MAX_MULT); // 连续滚动能吃到 12× 上限

  // 迅速爬到上限：100px 一格、40ms 间隔（25 格/秒）第二拍就顶到 12×，不是「几帧才 2×」
  let burst = wheelVelocityStep(0, Number.POSITIVE_INFINITY, 100);
  assert.equal(accelMult(burst), 1); // 起手第一拍仍旧 1×（不抢跑）
  burst = wheelVelocityStep(burst, 40, 100);
  assert.ok(accelMult(burst) >= 10, `第二拍应已 ≥10×，实际 ${accelMult(burst)}`);
  burst = wheelVelocityStep(burst, 40, 100);
  assert.equal(accelMult(burst), ACCEL.MAX_MULT); // 第三拍锁在上限

  // 慢拨（间隔接近重置线）仍只有 1.5–2.5×，不会一拨就飞
  let gentle = wheelVelocityStep(0, Number.POSITIVE_INFINITY, 100);
  gentle = wheelVelocityStep(gentle, 150, 100);
  assert.ok(accelMult(gentle) < 2.5, `慢拨倍率要低，实际 ${accelMult(gentle)}`);
  // 停顿超 180ms 直接回 1×：慢速保持原生
  assert.equal(accelMult(wheelVelocityStep(9000, 200, 100)), 1);

  // 反向：不继承正向速度，从当前方向重新累积
  const rev = wheelVelocityStep(vel, 32, -100);
  assert.ok(rev < 0);
  assert.ok(Math.abs(rev) < Math.abs(vel)); // 反向只需一拍，不会把旧速度带过来
});

// 触控板判别：细密小增量放行；离散大增量/快甩走加速
test('触控板判别：连续小增量放行、鼠标滚轮大增量与快速甩动不被误放行', () => {
  // 起手小增量（触控板）
  assert.equal(isTrackpadGesture([], { t: 0, gapMs: Number.POSITIVE_INFINITY, deltaPx: 8 }), true);
  // 细密小增量
  assert.equal(isTrackpadGesture([], { t: 100, gapMs: 12, deltaPx: 25 }), true);
  // 鼠标滚轮一格：增量大、间隔大 → 滚轮
  assert.equal(isTrackpadGesture([], { t: 100, gapMs: 60, deltaPx: 120 }), false);
  // 快速滚轮：间隔再小，增量大也不是触控板
  assert.equal(isTrackpadGesture([], { t: 100, gapMs: 30, deltaPx: 100 }), false);
  // 触控板持续流：历史已有 4 个细密小增量，当前大间隔但小增量仍放行
  const dense = [0, 1, 2, 3].map((i) => ({ t: i * 12, gapMs: 12, deltaPx: 10 }));
  assert.equal(isTrackpadGesture(dense, { t: 100, gapMs: 100, deltaPx: 30 }), true);
  // 同一历史里突然来个 120px 大增量 → 判滚轮，避免「触控板」状态吃掉鼠标甩动
  assert.equal(isTrackpadGesture(dense, { t: 100, gapMs: 40, deltaPx: 120 }), false);
  // 触控板流里不累积加速：每次命中触控板即清零
  let vel = 2000;
  if (isTrackpadGesture([], { t: 100, gapMs: 12, deltaPx: 20 })) vel = 0;
  assert.equal(vel, 0);
});

// 滚轮增量断言：整页大步不截断、慢速原样
test('滚轮追踪：慢速 0 步、快速有限步、整页增量不截断', () => {
  assert.equal(wheelExtraSteps(100), 0); // 慢速滚轮不加步
  assert.equal(wheelExtraSteps(ACCEL.SLOW_PX_S), 0); // 门槛处不加步
  assert.ok(wheelExtraSteps(ACCEL.FULL_PX_S) <= ACCEL.MAX_WHEEL_STEPS);
  assert.ok(wheelExtraSteps(ACCEL.FULL_PX_S) >= 1); // 快速滚轮至少多走一步（备查步数路）
  const page = wheelDelta(800, ACCEL.FULL_PX_S);
  assert.ok(page >= 800, '整页增量至少原样'); // 整页大步不截断
  assert.ok(page <= 800 * ACCEL.MAX_MULT + 1e-9);
  const tiny = wheelDelta(30, 100);
  assert.equal(tiny, 30); // 慢速小增量原样
  assert.equal(wheelDelta(-30, 100), -30); // 反向慢速对称
  const pageUp = wheelDelta(-800, ACCEL.FULL_PX_S);
  assert.ok(pageUp <= -800 && pageUp >= -800 * ACCEL.MAX_MULT - 1e-9); // 反向整页同样放大不越上限
  assert.equal(wheelDelta(Number.NaN, 5000), 0); // 非有限增量不滚
});
// 覆盖：慢速精确、快速封顶、累积到上限、触控板放行、衰减停机、惯性距离、整页不截断；DOM 接线靠 typecheck + 真机手测
