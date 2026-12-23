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
  isMomentumCancelKey,
  isTrackpadGesture,
  MOMENTUM_CANCEL_EVENT_TYPES,
  momentumEntryVelocity,
  momentumStep,
  pruneSamples,
  shouldCancelMomentumOnEvent,
  shouldReleaseWheelAtEdge,
  wheelDelta,
  wheelExtraSteps,
  wheelFrameDelta,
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

// 滚轮增量断言：整页大步按 max(1屏, |d|×3) 封顶、慢速原样
test('滚轮追踪：慢速 0 步、快速有限步、整页增量不超保险丝', () => {
  assert.equal(wheelExtraSteps(100), 0); // 慢速滚轮不加步
  assert.equal(wheelExtraSteps(ACCEL.SLOW_PX_S), 0); // 门槛处不加步
  assert.ok(wheelExtraSteps(ACCEL.FULL_PX_S) <= ACCEL.MAX_WHEEL_STEPS);
  assert.ok(wheelExtraSteps(ACCEL.FULL_PX_S) >= 1); // 快速滚轮至少多走一步（备查步数路）
  const page = wheelDelta(800, ACCEL.FULL_PX_S);
  assert.ok(page >= 800, '整页增量至少原样'); // 整页大步不缩水
  assert.ok(page <= 800 * ACCEL.WHEEL_EVENT_MAX_GROWTH + 1e-9); // 但不超过原始 3 倍
  const tiny = wheelDelta(30, 100);
  assert.equal(tiny, 30); // 慢速小增量原样
  assert.equal(wheelDelta(-30, 100), -30); // 反向慢速对称
  const pageUp = wheelDelta(-800, ACCEL.FULL_PX_S);
  assert.ok(pageUp <= -800 && pageUp >= -800 * ACCEL.WHEEL_EVENT_MAX_GROWTH - 1e-9); // 反向整页同样按保险丝上限
  assert.equal(wheelDelta(Number.NaN, 5000), 0); // 非有限增量不滚
});

// 惯性取消点：wheel/touchstart 一律取消，keydown 仅翻页/首尾/方向键
test('惯性取消点：wheel/touchstart 与 PageUp/PageDown/Home/End/方向键', () => {
  assert.deepEqual([...MOMENTUM_CANCEL_EVENT_TYPES], ['wheel', 'keydown', 'touchstart']); // 三类监听挂同一元素
  for (const type of ['wheel', 'touchstart']) {
    assert.equal(shouldCancelMomentumOnEvent(type), true, `${type} 应取消惯性`);
    assert.equal(shouldCancelMomentumOnEvent(type, 'a'), true); // 非键盘事件不看 key
  }
  for (const key of ['PageUp', 'PageDown', 'Home', 'End', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']) {
    assert.equal(isMomentumCancelKey(key), true, `${key} 应取消惯性`);
    assert.equal(shouldCancelMomentumOnEvent('keydown', key), true);
  }
  for (const key of ['a', 'A', 'Enter', 'Escape', ' ', 'Shift', 'Tab']) {
    assert.equal(isMomentumCancelKey(key), false, `${key} 不应取消惯性`);
    assert.equal(shouldCancelMomentumOnEvent('keydown', key), false); // 非滚动键不打断
  }
  assert.equal(shouldCancelMomentumOnEvent('pointerdown', 'ArrowDown'), false); // 只有三类事件取消
  assert.equal(shouldCancelMomentumOnEvent('scroll'), false);
});

// 到界放行：到顶向上/到底向下不拦截，界内或反向继续接管
test('到界放行：顶部向上/底部向下放行，界内与反向仍接管', () => {
  const H = 3000;
  const C = 800;
  const MAX = H - C; // 2200
  assert.equal(shouldReleaseWheelAtEdge(0, H, C, -100), true); // 已在顶继续向上 → 放行原生滚动链
  assert.equal(shouldReleaseWheelAtEdge(0.5, H, C, -100), true); // 高分屏小数 scrollTop 容差内仍放行
  assert.equal(shouldReleaseWheelAtEdge(0, H, C, 100), false); // 在顶向下滚 → 继续接管加速
  assert.equal(shouldReleaseWheelAtEdge(MAX, H, C, 100), true); // 已在底继续向下 → 放行
  assert.equal(shouldReleaseWheelAtEdge(MAX - 0.5, H, C, 100), true);
  assert.equal(shouldReleaseWheelAtEdge(MAX, H, C, -100), false); // 在底向上滚 → 继续接管
  assert.equal(shouldReleaseWheelAtEdge(1000, H, C, 100), false); // 界内不误放行
  assert.equal(shouldReleaseWheelAtEdge(1000, H, C, -100), false);
  // 内容不足一屏（不可滚）：上下都朝界外 → 都放行，交给父级/页面
  assert.equal(shouldReleaseWheelAtEdge(0, 500, 800, 100), true);
  assert.equal(shouldReleaseWheelAtEdge(0, 500, 800, -100), true);
  // 零增量不误判
  assert.equal(shouldReleaseWheelAtEdge(0, H, C, 0), false);
  assert.equal(shouldReleaseWheelAtEdge(0, H, C, Number.NaN), false);
});

// 滚轮单事件/单帧上限：min(加速后增量, max(1 屏, |d|×3))，整页事件不再被放大到十几屏
test('滚轮上限：单事件与 rAF 合并帧都封顶，整页 deltaMode=2 最多放大 3 倍', () => {
  const screen = 800;
  // 普通一格 100px：12× 原始 1200，视口 800 时被一屏保险丝钳到 800
  assert.equal(wheelDelta(100, ACCEL.FULL_PX_S, screen), 800);
  // 慢速/视口足够大时 12× 曲线手感不变（100×12=1200 不被提前截断）
  assert.equal(wheelDelta(100, ACCEL.FULL_PX_S, 1200), 1200);
  assert.equal(wheelDelta(100, 0, screen), 100); // 慢速严格 1×
  // 整页事件（deltaMode=2 归一后 raw=clientHeight=800）：cap=max(800, 800×3)=2400，不是 12×9600
  const page = wheelDelta(screen, ACCEL.FULL_PX_S, screen);
  assert.equal(page, 2400);
  assert.ok(page <= screen * 3, '整页事件最多 3 屏');
  assert.ok(page < screen * ACCEL.MAX_MULT, '不再被 12× 放大到十几屏');
  assert.equal(wheelDelta(-800, ACCEL.FULL_PX_S, screen), -2400); // 反向对称
  // 行模式 3 行 = 48px 慢速原样，不因保险丝缩水
  assert.equal(wheelDelta(48, 0, screen), 48);
  assert.equal(wheelDelta(Number.NaN, ACCEL.FULL_PX_S, screen), 0);
  assert.equal(wheelDelta(0, ACCEL.FULL_PX_S, screen), 0);

  // rAF 合并一帧多个事件：再钳一次，防同帧叠飞
  assert.equal(wheelFrameDelta(5000, 100, screen), 800); // 小事件叠加 → 最多一屏/帧
  assert.equal(wheelFrameDelta(-5000, 100, screen), -800);
  assert.equal(wheelFrameDelta(5000, 800, screen), 2400); // 整页事件叠加 → 最多 3 倍
  assert.equal(wheelFrameDelta(-5000, 800, screen), -2400);
  assert.equal(wheelFrameDelta(300, 100, screen), 300); // 正常小帧不截断
  assert.equal(wheelFrameDelta(0, 800, screen), 0);
});
// 覆盖：慢速精确、快速封顶、累积到上限、触控板放行、衰减停机、惯性距离、整页不截断；DOM 接线靠 typecheck + 真机手测
