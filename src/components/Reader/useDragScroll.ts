import { useEffect, type RefObject } from 'react';
import {
  ACCEL,
  estimateVelocity,
  momentumEntryVelocity,
  momentumStep,
  pruneSamples,
  shouldCancelMomentumOnEvent,
  type Sample,
} from './velocity';

/**
 * 按住拖动来滚动（上下模式漫画、小说滚动模式）。拖动过程跟手（慢速精确）；
 * 松手按近 120ms 尾速（≥250px/s 且末次移动距松手 ≤90ms）进惯性续滑，
 * 入口速度随甩动幅度增大（上限 9000px/s），半衰 190ms 指数衰减，最长 1800ms 停住。
 * 慢速/停顿后松手不进惯性，精确停在跟手处；撞到容器头尾立即停。
 *
 * 只接管鼠标/触控笔：触摸交给系统原生惯性滚动，硬抢反而更顿。
 * epoch 用来在滚动容器刚挂载 / 换排版时重新绑一次——ref 本身不会触发 effect。
 *
 * 惯性互斥：惯性进行中，同一元素的 wheel、滚动键（PageUp/PageDown/Home/End/方向键）、
 * touchstart 任一发生即 cancelMomentum()（停 rAF、清速度），避免与 velocity.ts 的
 * useAccelWheel 抢同一个 scrollTop（甩一下再回滚，惯性还在往前顶）。
 *
 * 滚轮加速度在 velocity.ts 的 useAccelWheel，两条路共用同一套纯函数；
 * 本钩仍只处理指针拖动，滚轮间隔判定（触控板放行）留在 velocity.ts。
 */
export function useDragScroll(
  ref: RefObject<HTMLElement | null>,
  enabled: boolean,
  epoch: number,
  opts?: { accel?: boolean },
) {
  const accel = opts?.accel !== false; // 默认开；传 { accel: false } 回退纯跟手无惯性
  useEffect(() => {
    const el = ref.current;
    if (!el || !enabled) return;
    let down = false;
    let moved = false;
    let sx = 0;
    let sy = 0;
    let top = 0;
    let pid = -1;
    // 加速度尾速：记近窗口位移样本，松手按尾速惯性续滑
    let samples: Sample[] = [];
    let lastMoveAt = 0;
    let raf = 0;
    let momentumVel = 0;
    const cancelMomentum = () => { // 停掉在飞惯性并清速度
      if (raf) { window.cancelAnimationFrame(raf); raf = 0; }
      momentumVel = 0; // 半衰状态清零：下一帧不会再被接上
    };

    // 按钮、链接、输入框和 antd 控件不抢拖动
    const isControl = (target: EventTarget | null) => !!(target as HTMLElement | null) // 控件不抢拖动
      ?.closest?.('button, a, input, textarea, select, .ant-slider, .ant-select, .no-drag');

    const scrollClamped = (target: number) => { // 写 scrollTop 前钳到 [0, max]
      const max = Math.max(0, el.scrollHeight - el.clientHeight);
      el.scrollTop = Math.min(max, Math.max(0, target)); // 钳到容器范围，拖出头不越界
    };

    const onDown = (e: PointerEvent) => { // 按下掐断惯性并重置尾速样本
      if (e.pointerType === 'touch' || e.button !== 0 || isControl(e.target)) return;
      cancelMomentum(); // 重新按下立刻掐断上一轮惯性
      down = true;
      moved = false;
      sx = e.clientX;
      sy = e.clientY;
      top = el.scrollTop;
      pid = e.pointerId;
      // 以按下位置作为起点样本：单次快速甩动也能估出尾速
      const now = e.timeStamp || performance.now();
      samples = accel ? [{ t: now, y: top }] : [];
      lastMoveAt = 0;
    };

    const onMove = (e: PointerEvent) => { // 跟手写 scrollTop 并记尾速样本
      if (!down || e.pointerId !== pid) return;
      const dx = e.clientX - sx;
      const dy = e.clientY - sy;
      if (!moved) {
        // 先动过 6px 才算拖动，避免手抖把双击 / 点击吃掉
        if (Math.abs(dx) + Math.abs(dy) < 6) return;
        moved = true;
        el.classList.add('drag-scroll');
        try { el.setPointerCapture(pid); } catch { /* 指针可能已经抬起 */ }
      }
      e.preventDefault();
      scrollClamped(top - dy);
      if (accel) {
        const now = e.timeStamp || performance.now();
        samples.push({ t: now, y: top - dy }); // 以目标滚动位置为 y 估尾速
        samples = pruneSamples(samples, now);
        lastMoveAt = now;
      }
    };

    const startMomentum = (initialVel: number) => { // 松手惯性：半衰 190ms 指数衰减滑行
      cancelMomentum();
      momentumVel = initialVel;
      let last = performance.now();
      let elapsed = 0;
      const frame = (now: number) => {
        raf = 0;
        const dt = Math.min(50, Math.max(0, now - last)); // 单帧上限，切后台回来不跳跃
        last = now;
        elapsed += dt;
        const { step, nextVel, stopped } = momentumStep(momentumVel, dt);
        momentumVel = nextVel;
        const before = el.scrollTop;
        if (step !== 0) scrollClamped(before + step);
        const hitEdge = step !== 0 && Math.abs(el.scrollTop - before) < Math.abs(step) * 0.5;
        if (stopped || hitEdge || elapsed >= ACCEL.MAX_MOMENTUM_MS) { momentumVel = 0; return; } // 衰减/撞边/超时三路停
        raf = window.requestAnimationFrame(frame);
      };
      raf = window.requestAnimationFrame(frame);
    };

    const finish = (ev?: PointerEvent) => { // pointerup 按尾速进惯性，cancel 不进
      if (!down) return;
      down = false;
      el.classList.remove('drag-scroll');
      if (!moved) { samples = []; return; }
      moved = false;
      // 松手惯性：只有真拖动过且正常 pointerup（非 pointercancel）才续滑；慢速/迟滞直接停
      if (accel && ev && ev.type === 'pointerup' && samples.length >= 2) {
        const now = ev.timeStamp || performance.now();
        const ago = lastMoveAt ? now - lastMoveAt : 999;
        const vel = estimateVelocity(samples, now);
        const entry = momentumEntryVelocity(vel, ago);
        if (entry !== 0) startMomentum(entry); // 慢速/迟滞时 entry=0，直接停
      }
      samples = [];
      // 拖完松手会补一个 click，双击也会被拆掉：吞掉这一次
      const swallow = (ev: MouseEvent) => {
        ev.stopPropagation();
        ev.preventDefault();
      };
      window.addEventListener('click', swallow, { capture: true, once: true });
    };

    // 惯性互斥取消点：wheel/touchstart 挂在同一滚动元素上；keydown 同元素挂一份，
    // 另在 window 捕获阶段挂一份（正文容器未必可聚焦，翻页键通常落在 body/工具栏，
    // 仍要抢在阅读器翻页前停惯性）。cancelMomentum 幂等，双挂不会重复做事。
    const onMomentumInterrupt = (e: Event) => { // wheel/touch 一律，keydown 只认翻页/首尾/方向键
      if (!shouldCancelMomentumOnEvent(e.type, (e as KeyboardEvent).key)) return;
      cancelMomentum();
    };

    el.addEventListener('pointerdown', onDown);
    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerup', finish);
    el.addEventListener('pointercancel', finish);
    el.addEventListener('wheel', onMomentumInterrupt, { passive: true });
    el.addEventListener('touchstart', onMomentumInterrupt, { passive: true });
    el.addEventListener('keydown', onMomentumInterrupt);
    window.addEventListener('keydown', onMomentumInterrupt, true);
    return () => {
      cancelMomentum();
      el.classList.remove('drag-scroll');
      el.removeEventListener('pointerdown', onDown);
      el.removeEventListener('pointermove', onMove);
      el.removeEventListener('pointerup', finish);
      el.removeEventListener('pointercancel', finish);
      el.removeEventListener('wheel', onMomentumInterrupt);
      el.removeEventListener('touchstart', onMomentumInterrupt);
      el.removeEventListener('keydown', onMomentumInterrupt);
      window.removeEventListener('keydown', onMomentumInterrupt, true);
    };
  }, [ref, enabled, epoch, accel]);
}
