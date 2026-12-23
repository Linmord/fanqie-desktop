import { useEffect, type RefObject } from 'react';

/**
 * 加速度滚动纯函数 + DOM 挂接：速度 → 增量加成、松手惯性衰减。
 *
 * 公式：倍率 = 1 + clamp((|速度|−400)/(3000−400), 0, 1) × 2.5（范围 1×–3.5×）；
 * 滚轮增量 = 原生增量 × 倍率（整页大步不截断）；
 * 拖动松手惯性速度半衰约 110ms（每帧 ×0.5^(dt/110)），低于 60px/s 即停。
 * 纯函数集中于此便于单测（tests/velocity.test.mjs），DOM 接线只做引用与节流。
 * 小说滚动（.reader-body）与漫画上下条（.comic-strip）共用同一档曲线，不碰翻页/左右模式。
 * 加速仍经原生 scrollTop 写入，onScroll/懒加载/进度记录路径不变。
 */
// 曲线常数区（改参只改这里，公式别动）
export const ACCEL = { // 曲线参数总览：窗口 120ms、慢速阈 400、满加速 3000、倍率上限 3.5×
  /** 窗口：取最近 120ms 的位移变化来估速（拖动尾速与滚轮累计共用） */
  WINDOW_MS: 120, // 估速窗口（ms）
  /** 慢速区上限 px/s：低于此速度（400）倍率=1 */
  SLOW_PX_S: 400, // 慢速阈（px/s），低于它倍率=1
  /** 满加速区 px/s：达到此速度倍率=上限（3000） */
  FULL_PX_S: 3000, // 满加速阈（px/s），达到即倍率上限
  /** 倍率上限（3.5×） */
  MAX_MULT: 3.5, // 倍率上限
  /** 倍率下限（慢速区恒为该值=1，避免微调跟手发迟） */
  MIN_MULT: 1, // 倍率下限
  /** 松手惯性最长动画毫秒（850ms） */
  MAX_MOMENTUM_MS: 850, // 惯性时长上限（ms）
  /** 惯性速度下限 px/s：低于此值（60）就停，避免蠕动收尾 */
  STOP_PX_S: 60, // 惯性停机速度（px/s）
  /** 一帧惯性最多走 px（单帧保险丝，防止一帧跳到底） */
  MAX_FRAME_STEP_PX: 90, // 惯性单帧步长上限（px）
  /** 步数路（wheelExtraSteps，仅保留纯函数与测试）最大步数 */
  MAX_WHEEL_STEPS: 3,
};

export function clamp(v: number, lo: number, hi: number) { // 通用钳值到 [lo, hi]
  return Math.min(hi, Math.max(lo, v));
}

/** 安全数值：非有限 → 回退 */
export function safeNum(v: number, fallback = 0) { // 非有限数回退，避免 NaN 污染滚动
  return Number.isFinite(v) ? v : fallback;
}

/**
 * 速度 → 倍率：慢速 1，快速线性升到上限。
 * 公式：mult = clamp(1 + (speed - SLOW) / (FULL - SLOW) * (MAX_MULT - 1), MIN, MAX)
 * 只取速度绝对值，方向留在增量本身。
 */
export function accelMult(speedPxS: number, cfg = ACCEL) { // 速度→倍率：慢速 1、快速线性至上限
  const s = Math.abs(safeNum(speedPxS));
  if (s <= cfg.SLOW_PX_S) return cfg.MIN_MULT; // 慢速区倍率恒 1，微调精确
  const t = clamp((s - cfg.SLOW_PX_S) / (cfg.FULL_PX_S - cfg.SLOW_PX_S), 0, 1);
  return cfg.MIN_MULT + t * (cfg.MAX_MULT - cfg.MIN_MULT); // 线性插值到 MAX_MULT 并钳住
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

/** 惯性一帧的速度衰减：指数衰减，半衰 ~110ms。给定 dtMs 返回新速度。 */
export function decayVelocity(velPxS: number, dtMs: number) { // 半衰 110ms 指数衰减
  const v = safeNum(velPxS);
  if (v === 0) return 0;
  const dt = Math.max(0, safeNum(dtMs));
  if (dt === 0) return v;
  // 半衰 ~110ms：每帧乘 0.5^(dt/110)
  const factor = Math.pow(0.5, dt / 110);
  return v * factor;
}

/**
 * 惯性一帧步长：衰减后的速度 * dt。松手速度直接取拖动尾速的钳制值，
 * 这里只做衰减与单帧步长封顶。
 * 返回 {step, nextVel, stopped}
 */
export function momentumStep(velPxS: number, dtMs: number, cfg = ACCEL) { // 惯性一帧：衰减后步长封顶 90px
  const dt = clamp(safeNum(dtMs), 0, 50); // 单帧 dt 钳 50ms，切后台回来不跳跃
  const v = safeNum(velPxS);
  if (Math.abs(v) < cfg.STOP_PX_S) {
    return { step: 0, nextVel: 0, stopped: true }; // 低于 60px/s 硬停，不蠕动收尾
  }
  if (dt === 0) return { step: 0, nextVel: v, stopped: false }; // 零时长帧保持速度，等下一帧
  const nextVel = decayVelocity(v, dt);
  if (Math.abs(nextVel) < cfg.STOP_PX_S) {
    return { step: 0, nextVel: 0, stopped: true };
  }
  const raw = nextVel * (dt / 1000);
  const step = clamp(raw, -cfg.MAX_FRAME_STEP_PX, cfg.MAX_FRAME_STEP_PX); // 单帧步长封顶
  return { step, nextVel, stopped: false };
}

/**
 * 松手该不该进惯性：速度够大才进；太小直接停（慢速微调精确收尾）。
 * 返回可用进入惯性的速度（钳到 [STOP, 最大]），不够则 0。
 */
export function momentumEntryVelocity(velPxS: number, eventsAgoMs = 0, cfg = ACCEL) { // 松手入门槛：≥400px/s 且末次移动 ≤90ms 前
  const v = safeNum(velPxS);
  if (Math.abs(v) < cfg.SLOW_PX_S) return 0; // 慢速松手不进惯性，精确停
  // 松手前最后一次移动太久远，速度不可信
  if (eventsAgoMs > 90) return 0; // 末次移动太久远，尾速不可信
  // 上限保险丝：3000 px/s（入口速度封顶）
  return clamp(v, -cfg.FULL_PX_S, cfg.FULL_PX_S); // 入口速度钳 [-3000, 3000]
}

/** 步数路纯函数：把连续快滚的累计速度换成额外步数（慢速 0 步，快速最多 MAX_WHEEL_STEPS）；仅保留作对照测试，实际接线走 wheelDelta 单路，避免双重放大。 */
export function wheelExtraSteps(speedPxS: number, cfg = ACCEL) { // 步数路 0..MAX_WHEEL_STEPS 步
  const s = Math.abs(safeNum(speedPxS));
  if (s <= cfg.SLOW_PX_S) return 0; // 慢速滚轮不加步
  const t = clamp((s - cfg.SLOW_PX_S) / (cfg.FULL_PX_S - cfg.SLOW_PX_S), 0, 1);
  return Math.round(t * cfg.MAX_WHEEL_STEPS); // 0..MAX_WHEEL_STEPS
}

/**
 * 滚轮一拍的实际增量：原生增量乘速度倍率（applyAccelDelta）。
 * wheelExtraSteps 不参与接线，避免双重放大。
 */
export function wheelDelta(deltaPx: number, speedPxS: number, cfg = ACCEL) { // 滚轮单路增量 = 原生 × 倍率（封顶）
  // cap 按 delta 本身放：大步长滚轮（整页翻）不截断，小增量加强
  const cap = Math.max(120, Math.abs(safeNum(deltaPx)) * cfg.MAX_MULT); // 整页大步按倍率上限放行，不截断
  return applyAccelDelta(deltaPx, speedPxS, cap, cfg);
}

// ---------------------------------------------------------------------------
// DOM 接线
// ---------------------------------------------------------------------------

/**
 * 滚轮加速度接线：追踪最近 120ms 内 deltaY 累计位移估速，慢速倍率 1 等价原生，快速放大（上限 3.5×）并节流到 rAF 一次。
 * 离散滚轮接管时 preventDefault 并 rAF 合并：慢速倍率 1 结果等价原生，但避免原生
 * 再滚一遍造成双重滚动；触控板细密流（间隔<40ms 且步长<40px）直接放行原生惯性。
 * - 只接管非 Ctrl/Meta 的滚轮（Ctrl 是缩放，交给 useReaderZoom）；
 * - deltaMode 为 1（行）时先 *16 折 px；deltaMode 为 2（页）为一整页，乘 clientHeight；
 * - 滚轮追踪窗口 120ms 估速；倍率上限 3.5×，单帧合并后钳到容器范围。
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
  useEffect(() => {
    const el = ref.current;
    if (!el || !enabled) return;

    const samples: Sample[] = [];
    let raf = 0;
    let pendingDelta = 0;
    let lastEventAt = 0;

    const doScroll = (deltaPx: number) => { // 按纯函数增量钳到容器范围写 scrollTop
      if (opts?.scrollByPx) { opts.scrollByPx(el, deltaPx); return; }
      const maxTop = Math.max(0, el.scrollHeight - el.clientHeight);
      const next = clamp(el.scrollTop + deltaPx, 0, maxTop);
      el.scrollTop = next;
    };

    const flush = () => { // rAF 合并：一帧只滚一次合并增量
      raf = 0;
      if (pendingDelta === 0) return;
      const d = pendingDelta;
      pendingDelta = 0;
      doScroll(d);
    };

    const onWheel = (e: WheelEvent) => { // 追踪累计位移估速，离散接管/细密放行
      if (e.ctrlKey || e.metaKey) return; // Ctrl/⌘+滚轮是缩放，放行
      if (!e.deltaY) return;
      const now = e.timeStamp || performance.now();
      // 归一：行 *16，页 * clientHeight
      let raw = e.deltaY;
      if (e.deltaMode === 1) raw = raw * 16;
      else if (e.deltaMode === 2) raw = raw * Math.max(1, el.clientHeight);
      // 纯横向滚轮不接管
      if (Math.abs(raw) < 1) return; // 纯横向/零增量不接管

      // 追踪速度：累计样本
      samples.push({ t: now, y: samples.length ? samples[samples.length - 1].y + raw : raw }); // 累计位移为 y，供窗口估速
      // 修剪
      let keep = pruneSamples(samples, now);
      samples.length = 0;
      samples.push(...keep);

      const vel = estimateVelocity(samples, now);
      // 触控板细密流：间隔<40ms 且步长<40px → 原生惯性已够顺，不拦截。
      // 鼠标滚轮是离散大步、间隔相对大，必走接管——哪怕慢速，倍率=1 时结果与原生等价，
      // 但要 preventDefault 才能统一节流，避免同一事件被原生滚一遍又被我们滚一遍。
      const gap = lastEventAt ? now - lastEventAt : 999;
      lastEventAt = now;
      const isTrackpadStream = gap < 40 && Math.abs(raw) < 40;
      if (isTrackpadStream) return; // 触控板细密流放行原生，不接管

      // 离散滚轮：接管（慢速倍率 1，快速放大；rAF 合并一帧内的多次事件，不一帧跳到底）
      e.preventDefault();
      const boosted = wheelDelta(raw, vel);
      pendingDelta += boosted; // 一帧内多次事件合并，flush 只滚一次
      if (!raf) raf = window.requestAnimationFrame(flush);
    };

    el.addEventListener('wheel', onWheel, { passive: false }); // 需 preventDefault 拦截原生，故非 passive
    return () => {
      el.removeEventListener('wheel', onWheel);
      if (raf) window.cancelAnimationFrame(raf);
    };
  }, [ref, enabled, epoch]); // opts.scrollByPx 一般不存在
}
