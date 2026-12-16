import { useEffect, useRef, type MutableRefObject, type RefObject } from 'react';
import type { ComicMode } from '@/types';
import {
  advanceAutoRead,
  autoProgressFill,
  autoProgressOffset,
  autoReadProgress,
  clampAutoReadDuration,
  createAutoReadState,
  resetAutoRead,
  resizeAutoReadDuration,
  type AutoReadState,
} from './autoReadEngine';

export interface AutoReadHandle {
  barRef: { current: HTMLDivElement | null };
  progressRef: MutableRefObject<number>;
}

/**
 * 自动阅读：每个周期把内容往前推一步。周期进度从右向左走，最左端触发翻页并回到右端。
 * enabled=false 是显式暂停，suspended=true 是菜单/工具栏临时暂停；两者都保留剩余进度。
 * resetKey 变化（翻页、切章、手动滚动）才把本页周期重置到最右端。
 */
export function useAutoRead({
  enabled,
  suspended = false,
  mode,
  dwellMs,
  bodyRef,
  resetKey,
  onStep,
  onNextPage,
  onNextChapter,
  onEnd,
}: {
  enabled: boolean;
  /** 有菜单、工具栏、弹层等打开时传 true；只冻结，不关闭自动阅读 */
  suspended?: boolean;
  mode: ComicMode;
  dwellMs: number;
  bodyRef: RefObject<HTMLElement | null>;
  resetKey?: string;
  onStep?: () => boolean;
  onNextPage?: () => void;
  onNextChapter?: () => void;
  onEnd?: () => void;
}): AutoReadHandle {
  const chapterRef = useRef(onNextChapter);
  chapterRef.current = onNextChapter;
  const endRef = useRef(onEnd);
  endRef.current = onEnd;
  const stepRef = useRef(onStep);
  stepRef.current = onStep;
  const pageRef = useRef(onNextPage);
  pageRef.current = onNextPage;
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const bodyRefRef = useRef(bodyRef);
  bodyRefRef.current = bodyRef;
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;
  const suspendedRef = useRef(suspended);
  suspendedRef.current = suspended;

  const duration = clampAutoReadDuration(dwellMs);
  const stateRef = useRef<AutoReadState>(createAutoReadState(duration));
  if (stateRef.current.durationMs !== duration) {
    stateRef.current = resizeAutoReadDuration(stateRef.current, duration);
  }

  const lastKeyRef = useRef(resetKey);
  const steppedRef = useRef(false);
  const lastHeightRef = useRef(0);
  const stillRef = useRef(0);
  if (lastKeyRef.current !== resetKey) {
    lastKeyRef.current = resetKey;
    stateRef.current = resetAutoRead(stateRef.current);
    steppedRef.current = false;
    lastHeightRef.current = 0;
    stillRef.current = 0;
  }

  const barRef = useRef<HTMLDivElement | null>(null);
  const progressRef = useRef(autoReadProgress(stateRef.current));

  const paint = () => {
    const progress = autoReadProgress(stateRef.current);
    progressRef.current = progress;
    const bar = barRef.current;
    if (!bar) return;
    bar.style.setProperty('--auto-tip', autoProgressOffset(progress));
    bar.style.setProperty('--auto-fill', autoProgressFill(progress));
    bar.dataset.progress = progress.toFixed(4);
    bar.dataset.paused = (!enabled || suspended) ? 'true' : 'false';
    bar.dataset.pauseReason = !enabled ? 'explicit' : suspended ? 'menu' : '';
    bar.setAttribute('aria-valuenow', String(Math.round(progress * 100)));
    bar.setAttribute('aria-valuetext', `${Math.round(progress * 100)}%`);
  };

  // 挂载/切换暂停态时也刷新 DOM（例如从漫画条切换到小说条）
  useEffect(() => {
    paint();
  });

  useEffect(() => {
    paint();
    if (!enabled || suspended) return;

    let raf = 0;
    let last = performance.now();

    const advanceChapter = () => {
      if (chapterRef.current) chapterRef.current();
      else endRef.current?.();
    };

    const runStep = () => {
      const step = stepRef.current;
      if (step) {
        if (step()) {
          steppedRef.current = true;
        } else if (steppedRef.current) {
          advanceChapter();
        } else {
          steppedRef.current = true;
        }
        return;
      }
      if (pageRef.current) {
        pageRef.current();
        return;
      }
      if (modeRef.current !== 'vertical') return;
      const body = bodyRefRef.current.current;
      if (!body) return;
      const atBottom = body.scrollTop + body.clientHeight >= body.scrollHeight - 8;
      if (atBottom && steppedRef.current && body.scrollHeight <= lastHeightRef.current) {
        stillRef.current += 1;
        if (stillRef.current >= 2) endRef.current?.();
      } else {
        if (!atBottom) stillRef.current = 0;
        if (atBottom) steppedRef.current = true;
        lastHeightRef.current = body.scrollHeight;
        body.scrollBy({ top: Math.max(120, body.clientHeight * 0.9), behavior: 'smooth' });
      }
    };

    const frame = (now: number) => {
      if (!enabledRef.current || suspendedRef.current) return;
      const delta = Math.min(250, Math.max(0, now - last));
      last = now;
      const result = advanceAutoRead(stateRef.current, delta);
      stateRef.current = result.state;
      if (result.completed) runStep();
      paint();
      raf = window.requestAnimationFrame(frame);
    };

    raf = window.requestAnimationFrame(frame);
    return () => window.cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, suspended, dwellMs, resetKey, bodyRef]);

  return { barRef, progressRef };
}
