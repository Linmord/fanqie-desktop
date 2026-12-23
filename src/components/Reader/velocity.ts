import { useEffect, useRef, type RefObject } from 'react';

/**
 * 加速度滚动纯函数 + DOM 挂接：速度 → 增量加成、松手惯性衰减。
 *
 * 公式：倍率 = 1 + clamp((|速度|−100)/(1500−100), 0, 1)^2.0 × 11（范围 1×–12×）；
 * - 慢速区（<100px/s）严格 1×，微调/慢滚原样；
 * - 幂曲线（2.0 次）让中速过渡柔和、高速段陡增，甩得明显快；
 * - 滚轮速度用「事件间隔的瞬时速度 + EMA 状态累积」估，不依赖单帧窗口；
 *   连续加速会逐步逼近上限 12×（第二拍即可到 10× 以上），停顿 ≥180ms 自动回落重新起步。
 * 拖动松手惯性：≥250px/s 才进惯性，入口速度上限 9000px/s，半衰 190ms（每帧 ×0.5^(dt/190)），
 * 低于 50px/s 即停，单帧步长封顶 200px（防一帧跳屏）。
 * 本轮（Item 46）在 7× 档基础上再抬一档：门槛 150→100、满速 2000→1500、幂次 1.6→2.0、上限 7×→12×，
 * 惯性 6000→9000px/s、半衰 140→190ms、单帧 120→200px；慢速区与触控板放行规则不变。
 * 纯函数集中于此便于单测（tests/velocity.test.mjs），DOM 接线只做引用与节流。
 * 小说滚动（.reader-body）与漫画上下条（.comic-strip）共用同一档曲线，不碰翻页/左右模式。
 * 加速仍经原生 scrollTop 写入，onScroll/懒加载/进度记录路径不变。
 * Item 51：惯性进行中同元素 wheel/滚动键/touchstart 立即取消；容器到顶/到底且继续往外滚时
 * 不 preventDefault，放行原生滚动链；滚轮增量加绝对上限 max(1 屏, |d| × 3)，
 * 单事件与 rAF 合并后的单帧都过保险丝（deltaMode===2 整页事件最多放大 3 倍）。
 */
export const ACCEL = {
  /** 慢速区上限 px/s：低于此速度严格 1×；依据：慢拨单格间隔通常 >180ms，已被 WHEEL_IDLE_RESET_MS 重置为 1×，100 只用来吃掉手抖级速度与极慢拨 */
  SLOW_PX_S: 100,
  /** 满加速速度 px/s：达到即倍率上限；依据：鼠标一格 100px、67ms 间隔（约 15 格/秒）即 1500px/s，此档已算「明显在快拨」，再往上无梯度可分辨 */
  FULL_PX_S: 1500,
  /** 倍率上限（12×）：手测 7× 仍不够快；12× 让连续快拨一次顶到约 1.2 屏/事件，仍留出单帧保险丝余量，不到「一事件飞好几屏」的失控感 */
  MAX_MULT: 12,
  /** 倍率下限：慢速区恒为 1 */
  MIN_MULT: 1,
  /** 曲线幂次：2.0 让低速段缓升（400px/s 约 1.5×、800px/s 约 3.8×），只有真快拨（≥1200px/s）才陡升到 8×–12×，避免稍微滚快就猛跳 */
  CURVE_POWER: 2.0,
  /** 拖动尾速估速窗口 ms：取最近 120ms 首尾位移斜率 */
  WINDOW_MS: 120,
  /** 松手前最后一次移动必须在此 ms 内，否则尾速不可信 */
  MOMENTUM_IDLE_MS: 90,
  /** 松手进惯性门槛 px/s：慢速松开精确停住，真甩动才续滑 */
  MOMENTUM_MIN_PX_S: 250,
  /** 惯性入口速度上限 px/s：随甩动幅度增大，但封顶防止瞬移；9000px/s * 0.274 ≈ 2460px，够「一甩一屏多」 */
  MOMENTUM_MAX_PX_S: 9000,
  /** 惯性指数衰减半衰期 ms：190ms（旧 140ms）让长尾更明显，仍平滑不跳帧（60fps 每帧 ×0.94） */
  MOMENTUM_HALF_LIFE_MS: 190,
  /** 惯性最长动画毫秒：1800ms 兜底；9000px/s 衰减到 STOP 约需 1430ms，留余量不提前截断长尾 */
  MAX_MOMENTUM_MS: 1800,
  /** 惯性速度下限 px/s：低于此值硬停，避免蠕动收尾 */
  STOP_PX_S: 50,
  /** 一帧惯性最多走 px：单帧保险丝，防切后台回来一帧跳屏；200 仍小于半屏，正常 60fps 下 9000px/s 只走 150px，不触发 */
  MAX_FRAME_STEP_PX: 200,
  /** 滚轮相邻事件最小间隔 ms：防 0 间隔除零 */
  WHEEL_MIN_GAP_MS: 8,
  /** 滚轮停顿重置 ms：超过此间隔视为新一轮手势，当前事件从 1× 起步 */
  WHEEL_IDLE_RESET_MS: 180,
  /** 滚轮速度 EMA 系数：连续事件按此权重向瞬时速度收敛（可累积到上限）；0.6 让第二拍就到瞬时速度的 60%（快拨即顶 10× 以上），慢拨仍靠 180ms 停顿重置回 1× */
  WHEEL_VEL_ALPHA: 0.6,
  /** 滚轮瞬时速度上限 px/s：防异常时间戳造成天量速度 */
  WHEEL_MAX_VEL_PX_S: 8000,
  /** 触控板判别：事件间隔 ≤28ms 视为细密流（鼠标滚轮物理档位间隔通常 ≥40ms） */
  TRACKPAD_MAX_GAP_MS: 28,
  /** 触控板判别：单次增量 ≤60px 视为小增量（鼠标滚轮一格通常 100–120px） */
  TRACKPAD_MAX_DELTA_PX: 60,
  /** 触控板判别：起手第一个事件增量 ≤30px 通常来自触摸屏/触控板 */
  TRACKPAD_START_DELTA_PX: 30,
  /** 触控板判别：窗口内需累计的细密小增量事件数 */
  TRACKPAD_MIN_EVENTS: 4,
  /** 触控板判别：历史事件窗口 ms */
  TRACKPAD_WINDOW_MS: 200,
  /** 步数路（wheelExtraSteps，仅保留纯函数与测试）最大步数 */
  MAX_WHEEL_STEPS: 3,
  /** 滚轮单事件/单帧增量相对原始增量的最大放大倍数：整页事件最多 3 倍，不再被 12× 倍率放大到十几屏 */
  WHEEL_EVENT_MAX_GROWTH: 3,
  /** 滚轮增量保险丝的最小兜底屏高 px：clientHeight 缺失或为 0 时的默认一屏 */
  WHEEL_FALLBACK_VIEWPORT_PX: 900,
  /** 到界/到顶判定容差 px：高分屏 scrollTop 可能为小数 */
  WHEEL_EDGE_TOLERANCE_PX: 1,
};

export function clamp(v: number, lo: number, hi: number) { // 通用钳值到 [lo, hi]
  return Math.min(hi, Math.max(lo, v));
}

/** 安全数值：非有限 → 回退 */
export function safeNum(v: number, fallback = 0) { // 非有限数回退，避免 NaN 污染滚动
  return Number.isFinite(v) ? v : fallback;
}

/**
 * 速度 → 倍率：慢速严格 1，快速按幂曲线升至上限。
 * 公式：mult = 1 + clamp((|s| - SLOW)/(FULL - SLOW), 0, 1)^POWER × (MAX_MULT - 1)
 * 只取速度绝对值，方向留在增量本身。
 */
export function accelMult(speedPxS: number, cfg = ACCEL) { // 速度→倍率：慢速 1、快速幂曲线到上限
  const s = Math.abs(safeNum(speedPxS));
  if (s <= cfg.SLOW_PX_S) return cfg.MIN_MULT; // 慢速区严格 1×，微调精确
  const t = clamp((s - cfg.SLOW_PX_S) / (cfg.FULL_PX_S - cfg.SLOW_PX_S), 0, 1);
  const curved = Math.pow(t, cfg.CURVE_POWER); // 幂曲线：中速柔和、高速陡增
  return cfg.MIN_MULT + curved * (cfg.MAX_MULT - cfg.MIN_MULT);
}

/**
 * 一帧增量加成：增量 * 倍率，并给总步长封顶。
 * capPx 是这一帧绝对上限（保险丝），防止一帧跳到底。
 */
export function applyAccelDelta(deltaPx: number, speedPxS: number, capPx = 300, cfg = ACCEL) { // 增量×倍率并单帧封顶
  const d = safeNum(deltaPx);
  if (d === 0) return 0;
  const mult = accelMult(speedPxS, cfg);
  return clamp(d * mult, -capPx, capPx); // cap 是单帧保险丝，绝不无限放大
}

/** 样本点：t=时刻 ms，y=位置 px（滚动量或手势位移） */
export interface Sample { t: number; y: number } // 估速样本：时刻 ms + 位置 px

/**
 * 用最近窗口样本估速 px/s：取窗口内最早与最晚两点斜率。
 * 样本少于 2 或时间差太小 → 0。时间差 <8ms 视为噪声 → 0。
 * 丢弃不在窗口内的旧样本（在调用方维护或在此过滤副本时注意：这里不修改入参）。
 */
export function estimateVelocity(samples: readonly Sample[], now?: number, cfg = ACCEL) { // 窗口首尾斜率估速 px/s
  if (!samples.length) return 0;
  const end = now ?? samples[samples.length - 1].t; // 窗口终点，默认取最后一个样本时刻
  const win: Sample[] = [];
  for (const s of samples) {
    if (end - s.t <= cfg.WINDOW_MS) win.push(s); // 只取 120ms 窗口内样本估速
  }
  if (win.length < 2) return 0; // 单点估不出速度，归零走慢速路径
  const a = win[0];
  const b = win[win.length - 1];
  const dt = b.t - a.t;
  if (dt < 8) return 0; // 时间差太小是噪声，归零
  return (b.y - a.y) / (dt / 1000); // 首尾斜率即平均速度 px/s
}

/** 修剪旧样本：只保留窗口内，返回新数组（顺带限长防止无限增长） */
export function pruneSamples(samples: readonly Sample[], now: number, cfg = ACCEL) { // 只留窗口内样本并封顶 40
  const win = samples.filter((s) => now - s.t <= cfg.WINDOW_MS);
  return win.length > 40 ? win.slice(-40) : win; // 封顶 40 防无限增长，120ms 窗口内足够
}

/** 惯性一帧的速度衰减：指数衰减，半衰 190ms。给定 dtMs 返回新速度。 */
export function decayVelocity(velPxS: number, dtMs: number, cfg = ACCEL) { // 半衰 190ms 指数衰减
  const v = safeNum(velPxS);
  if (v === 0) return 0;
  const dt = Math.max(0, safeNum(dtMs));
  if (dt === 0) return v;
  const factor = Math.pow(0.5, dt / cfg.MOMENTUM_HALF_LIFE_MS);
  return v * factor;
}

/**
 * 惯性一帧步长：衰减后的速度 * dt。松手速度直接取拖动尾速的钳制值，
 * 这里只做衰减与单帧步长封顶。
 * 返回 {step, nextVel, stopped}
 */
export function momentumStep(velPxS: number, dtMs: number, cfg = ACCEL) { // 惯性一帧：衰减后步长封顶 200px
  const dt = clamp(safeNum(dtMs), 0, 50); // 单帧 dt 钳 50ms，切后台回来不跳跃
  const v = safeNum(velPxS);
  if (Math.abs(v) < cfg.STOP_PX_S) {
    return { step: 0, nextVel: 0, stopped: true }; // 低于下限硬停，不蠕动收尾
  }
  if (dt === 0) return { step: 0, nextVel: v, stopped: false }; // 零时长帧保持速度，等下一帧
  const nextVel = decayVelocity(v, dt, cfg);
  if (Math.abs(nextVel) < cfg.STOP_PX_S) {
    return { step: 0, nextVel: 0, stopped: true };
  }
  const raw = nextVel * (dt / 1000);
  const step = clamp(raw, -cfg.MAX_FRAME_STEP_PX, cfg.MAX_FRAME_STEP_PX); // 单帧步长封顶
  return { step, nextVel, stopped: false };
}

/**
 * 松手该不该进惯性：速度够大才进；太小直接停（慢速微调精确收尾）。
 * 返回可用进入惯性的速度（钳到 [MOMENTUM_MIN, MOMENTUM_MAX]），不够则 0。
 */
export function momentumEntryVelocity(velPxS: number, eventsAgoMs = 0, cfg = ACCEL) { // 松手门槛：≥250px/s 且末次移动 ≤90ms，入口钳 9000px/s
  const v = safeNum(velPxS);
  if (Math.abs(v) < cfg.MOMENTUM_MIN_PX_S) return 0; // 慢速松手不进惯性，精确停
  if (eventsAgoMs > cfg.MOMENTUM_IDLE_MS) return 0; // 末次移动太久远，尾速不可信
  return clamp(v, -cfg.MOMENTUM_MAX_PX_S, cfg.MOMENTUM_MAX_PX_S); // 入口速度随甩动幅度增大并钳上限
}

/** 步数路纯函数：把连续快滚的累计速度换成额外步数（慢速 0 步，快速最多 MAX_WHEEL_STEPS）；仅保留作对照测试，实际接线走 wheelDelta 单路，避免双重放大。 */
export function wheelExtraSteps(speedPxS: number, cfg = ACCEL) { // 步数路 0..MAX_WHEEL_STEPS 步
  const s = Math.abs(safeNum(speedPxS));
  if (s <= cfg.SLOW_PX_S) return 0; // 慢速滚轮不加步
  const t = clamp((s - cfg.SLOW_PX_S) / (cfg.FULL_PX_S - cfg.SLOW_PX_S), 0, 1);
  return Math.round(t * cfg.MAX_WHEEL_STEPS); // 0..MAX_WHEEL_STEPS
}

/**
 * 滚轮一拍的实际增量：原生增量乘速度倍率（applyAccelDelta），并加绝对保险丝：
 * cap = max(1 屏, |d| × 3)，结果 = min(加速后单事件增量, cap)（按方向钳 ±cap）。
 * 普通一格 100px 在 12× 下最多走一屏；deltaMode===2 的整页事件最多放大 3 倍，
 * 不再出现一次事件十几屏的失控。
 * wheelExtraSteps 不参与接线，避免双重放大。
 */
export function wheelDelta(deltaPx: number, speedPxS: number, viewportPx = ACCEL.WHEEL_FALLBACK_VIEWPORT_PX, cfg = ACCEL) { // 滚轮单事件增量 = min(原生 × 倍率, max(1 屏, |d| × 3))
  const d = safeNum(deltaPx);
  if (d === 0) return 0;
  const screen = Math.max(1, safeNum(viewportPx, cfg.WHEEL_FALLBACK_VIEWPORT_PX));
  const cap = Math.max(screen, Math.abs(d) * cfg.WHEEL_EVENT_MAX_GROWTH); // 至少一屏；整页事件最多放大 3 倍
  return applyAccelDelta(d, speedPxS, cap, cfg);
}

/**
 * 滚轮单帧保险丝：rAF 合并一帧内多个事件后再钳一次，避免同帧多事件叠加飞好几屏。
 * cap = max(1 屏, 本帧最大单事件原始增量 × 3)，结果钳到 ±cap。
 */
export function wheelFrameDelta(frameDeltaPx: number, maxRawEventPx: number, viewportPx = ACCEL.WHEEL_FALLBACK_VIEWPORT_PX, cfg = ACCEL) { // 滚轮单帧合并增量再钳一次
  const d = safeNum(frameDeltaPx);
  if (d === 0) return 0;
  const screen = Math.max(1, safeNum(viewportPx, cfg.WHEEL_FALLBACK_VIEWPORT_PX));
  const cap = Math.max(screen, Math.abs(safeNum(maxRawEventPx)) * cfg.WHEEL_EVENT_MAX_GROWTH);
  return clamp(d, -cap, cap);
}

/**
 * 滚动容器已到顶/到底且滚轮继续朝界外滚时返回 true：调用方不 preventDefault，
 * 让原生滚动链继续传给父级/页面。只看一次 scrollTop / scrollHeight / clientHeight 比较。
 */
export function shouldReleaseWheelAtEdge(scrollTop: number, scrollHeight: number, clientHeight: number, deltaPx: number, cfg = ACCEL) { // 到界放行判定
  const d = safeNum(deltaPx);
  if (d === 0) return false;
  const top = safeNum(scrollTop);
  const max = Math.max(0, safeNum(scrollHeight) - safeNum(clientHeight));
  const tol = cfg.WHEEL_EDGE_TOLERANCE_PX;
  if (d < 0) return top <= tol; // 向上滚且已在顶
  return top >= max - tol; // 向下滚且已在底
}

/** 会打断惯性的按键：翻页、首尾、方向键 */
const MOMENTUM_CANCEL_KEYS: ReadonlySet<string> = new Set([
  'PageUp',
  'PageDown',
  'Home',
  'End',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
]);

/** 该按键是否应取消拖动遗留惯性（非滚动键不打断） */
export function isMomentumCancelKey(key: string) { // 方向/翻页/首尾键取消惯性
  return MOMENTUM_CANCEL_KEYS.has(key);
}

/** 会取消拖动遗留惯性的 DOM 事件类型（useDragScroll 挂到同一滚动元素上） */
export const MOMENTUM_CANCEL_EVENT_TYPES = ['wheel', 'keydown', 'touchstart'] as const;

/** 该事件是否应取消惯性：wheel/touchstart 一律取消；keydown 只认翻页/首尾/方向键 */
export function shouldCancelMomentumOnEvent(type: string, key = '') { // 惯性互斥取消判定
  if (type === 'wheel' || type === 'touchstart') return true;
  if (type === 'keydown') return isMomentumCancelKey(key);
  return false;
}

// ---------------------------------------------------------------------------
// 滚轮速度状态 + 触控板判别（纯函数，供 useAccelWheel 与单测共用）
// ---------------------------------------------------------------------------

/** 一次滚轮事件的特征：时刻 ms、距上一事件的间隔 ms、归一后的增量 px */
export interface WheelTick { t: number; gapMs: number; deltaPx: number }

/**
 * 滚轮速度累积一步：用「事件间隔」算瞬时速度，再按 EMA 向它收敛。
 * - 首个事件 / 停顿超过 WHEEL_IDLE_RESET_MS：返回 0（这一拍按 1× 走），避免慢滚累积；
 * - 连续事件：prev 与 inst 按 WHEEL_VEL_ALPHA 混合，几拍内累积到接近瞬时速度（可到上限）；
 * - 反向滚动：丢弃旧方向速度，从当前方向重新累积。
 */
export function wheelVelocityStep(prevVel: number, gapMs: number, deltaPx: number, cfg = ACCEL) { // 滚轮状态估速 px/s
  const raw = safeNum(deltaPx);
  if (Math.abs(raw) < 1) return 0;
  if (!Number.isFinite(gapMs) || gapMs <= 0) return 0; // 没有间隔参照（首个事件）不加成
  if (gapMs >= cfg.WHEEL_IDLE_RESET_MS) return 0; // 停顿后重新起手，当前事件从 1× 算
  const g = Math.max(gapMs, cfg.WHEEL_MIN_GAP_MS); // 防 0 间隔除零
  const inst = clamp(raw / (g / 1000), -cfg.WHEEL_MAX_VEL_PX_S, cfg.WHEEL_MAX_VEL_PX_S); // 瞬时速度
  const prev = safeNum(prevVel);
  const base = prev === 0 || Math.sign(prev) !== Math.sign(inst) ? 0 : prev; // 反向不继承旧速度
  return base * (1 - cfg.WHEEL_VEL_ALPHA) + inst * cfg.WHEEL_VEL_ALPHA; // EMA 累积到上限
}

/**
 * 触控板细密流判别：
 * - 当前事件增量 ≤60px 且间隔 ≤28ms → 细密小增量，判定触控板（放行原生平滑滚动）；
 * - 起手第一个事件增量 ≤30px → 视为触控板起手，放行；
 * - 历史窗口内已有 ≥4 个细密小增量事件，且当前仍是小增量 → 继续按触控板放行；
 * - 大增量（鼠标滚轮一格 100–120px / 快速甩动）一律判为滚轮，走加速曲线。
 */
export function isTrackpadGesture(history: readonly WheelTick[], current: WheelTick, cfg = ACCEL) { // 触控板流判别
  const abs = Math.abs(safeNum(current.deltaPx));
  const gap = safeNum(current.gapMs, Number.POSITIVE_INFINITY);
  if (abs > cfg.TRACKPAD_MAX_DELTA_PX) return false; // 大增量：鼠标滚轮/快甩，不按触控板
  if (Number.isFinite(gap) && gap > 0 && gap <= cfg.TRACKPAD_MAX_GAP_MS) return true; // 细密节奏
  if (!Number.isFinite(gap) && abs <= cfg.TRACKPAD_START_DELTA_PX) return true; // 触控板起手小增量
  let denseSmall = 0;
  for (const tick of history) {
    const hAbs = Math.abs(safeNum(tick.deltaPx));
    const hGap = safeNum(tick.gapMs, Number.POSITIVE_INFINITY);
    if (hAbs <= cfg.TRACKPAD_MAX_DELTA_PX && hGap > 0 && hGap <= cfg.TRACKPAD_MAX_GAP_MS) denseSmall++;
  }
  return denseSmall >= cfg.TRACKPAD_MIN_EVENTS; // 历史已是细密流，当前小增量延续放行
}

// ---------------------------------------------------------------------------
// DOM 接线
// ---------------------------------------------------------------------------

interface WheelAccelState { vel: number; lastAt: number; ticks: WheelTick[] }

/**
 * 滚轮加速度接线：按事件间隔估瞬时速度并 EMA 累积到 12× 上限，慢速/停顿严格 1×；
 * rAF 合并一帧内多次事件后写入 scrollTop（结果钳到容器范围）。
 * 触控板连续小增量（间隔 ≤28ms 且增量 ≤60px）放行原生平滑滚动，不参与加速累积。
 * - 只接管非 Ctrl/Meta 的滚轮（Ctrl 是缩放，交给 useReaderZoom）；
 * - deltaMode 为 1（行）时先 *16 折 px；deltaMode 为 2（页）为一整页，乘 clientHeight；
 * - 到顶/到底且继续朝界外滚：不 preventDefault，放行原生滚动链（父级/页面可继续滚）；
 * - 单事件增量封顶 max(1 屏, |d|×3)，rAF 合并帧再封顶一次；整页事件不再被放大到十几屏；
 * - 状态放在 useRef：epoch 变化重新绑定时保留估速状态，连续滚动不会每帧从 1× 重算。
 */
export function useAccelWheel(
  ref: RefObject<HTMLElement | null>,
  enabled: boolean,
  epoch: number,
  opts?: {
    /** 改写 scrollTop 的回调（测试可注入）；默认 el.scrollTop += delta 并 clamp 到 scroll 范围 */
    scrollByPx?: (el: HTMLElement, deltaPx: number) => void;
  },
) {
  // 跨 effect 重绑保留估速状态：接章/加载新内容（epoch 变化）不会把倍率打回 1×
  const stateRef = useRef<WheelAccelState>({ vel: 0, lastAt: 0, ticks: [] });

  useEffect(() => {
    const el = ref.current;
    if (!el || !enabled) return;
    const state = stateRef.current;

    let raf = 0;
    let pendingDelta = 0;
    let pendingRawMax = 0;

    const doScroll = (deltaPx: number) => { // 按纯函数增量钳到容器范围写 scrollTop
      if (opts?.scrollByPx) { opts.scrollByPx(el, deltaPx); return; }
      const maxTop = Math.max(0, el.scrollHeight - el.clientHeight);
      const next = clamp(el.scrollTop + deltaPx, 0, maxTop);
      el.scrollTop = next;
    };

    const flush = () => { // rAF 合并：一帧只滚一次合并增量（再过单帧保险丝）
      raf = 0;
      if (pendingDelta === 0) {
        pendingRawMax = 0;
        return;
      }
      const d = wheelFrameDelta(pendingDelta, pendingRawMax, el.clientHeight, ACCEL);
      pendingDelta = 0;
      pendingRawMax = 0;
      doScroll(d);
    };

    const onWheel = (e: WheelEvent) => { // 估速累积 + 触控板放行/离散滚轮接管
      if (e.ctrlKey || e.metaKey) return; // Ctrl/⌘+滚轮是缩放，放行
      if (!e.deltaY) return;
      const now = e.timeStamp || performance.now();
      // 归一：行 *16，页 * clientHeight
      let raw = e.deltaY;
      if (e.deltaMode === 1) raw = raw * 16;
      else if (e.deltaMode === 2) raw = raw * Math.max(1, el.clientHeight);
      // 纯横向滚轮不接管
      if (Math.abs(raw) < 1) return; // 纯横向/零增量不接管

      const gap = state.lastAt ? now - state.lastAt : Number.POSITIVE_INFINITY;
      const history = state.ticks.filter((t) => now - t.t <= ACCEL.TRACKPAD_WINDOW_MS); // 只留 200ms 内历史
      const current: WheelTick = { t: now, gapMs: gap, deltaPx: raw };

      // 触控板细密流：放行原生平滑滚动，清空加速累积（不拦截也不 preventDefault）
      if (isTrackpadGesture(history, current)) {
        state.vel = 0;
        state.lastAt = now;
        state.ticks = [...history, current].slice(-12);
        return;
      }

      // 已到顶/到底且继续朝界外滚：放行原生滚动链（父级/页面可继续滚），不 preventDefault
      if (shouldReleaseWheelAtEdge(el.scrollTop, el.scrollHeight, el.clientHeight, raw, ACCEL)) {
        state.vel = 0; // 清掉估值状态，回头反向滚从 1× 重新起步
        state.lastAt = 0;
        state.ticks = [];
        return;
      }

      state.ticks = [...history, current].slice(-12);
      state.vel = wheelVelocityStep(state.vel, gap, raw, ACCEL);
      state.lastAt = now;

      // 离散滚轮：接管并 preventDefault，避免原生再滚一遍造成双重滚动
      e.preventDefault();
      const boosted = wheelDelta(raw, state.vel, el.clientHeight, ACCEL);
      pendingDelta += boosted; // 一帧内多次事件合并，flush 只滚一次
      pendingRawMax = Math.max(pendingRawMax, Math.abs(raw)); // 记录本帧最大原始事件，供单帧保险丝用
      if (!raf) raf = window.requestAnimationFrame(flush);
    };

    el.addEventListener('wheel', onWheel, { passive: false }); // 需 preventDefault 拦截原生，故非 passive
    return () => {
      el.removeEventListener('wheel', onWheel);
      if (raf) window.cancelAnimationFrame(raf);
    };
  }, [ref, enabled, epoch]); // opts.scrollByPx 一般不存在
}
