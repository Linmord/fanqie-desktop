import { useEffect, useRef } from 'react';
import type { ComicMode } from '@/types';

/**
 * 自动阅读：每停留 dwellMs 就把内容往前推一步。
 *
 * 上下模式推的是滚动位置（一次滚大半屏，留一点重叠），
 * 左右模式推的是页码。dwellMs 变了会重建定时器，拖动速度滑杆立刻生效。
 * 用户自己滚轮 / 滑动 / 按方向键时由调用方 pause()，这里不管。
 */
export function useAutoRead({ enabled, mode, dwellMs, bodyRef, onNextPage }: {
  enabled: boolean;
  mode: ComicMode;
  dwellMs: number;
  /** 上下模式要滚的那个容器 */
  bodyRef: React.RefObject<HTMLElement | null>;
  /** 左右模式推一页；上下模式传 undefined */
  onNextPage?: () => void;
}) {
  // 回调放 ref 里，避免每次渲染重建定时器把节奏打乱
  const nextRef = useRef(onNextPage);
  nextRef.current = onNextPage;
  const modeRef = useRef(mode);
  modeRef.current = mode;

  useEffect(() => {
    if (!enabled) return;
    let timer = 0;
    const tick = () => {
      const body = bodyRef.current;
      if (modeRef.current === 'vertical') {
        if (body) {
          // 滚大半屏而不是整屏：留一点上文，眼睛不用重新找位置
          const step = Math.max(120, body.clientHeight * 0.9);
          body.scrollBy({ top: step, behavior: 'smooth' });
        }
      } else {
        nextRef.current?.();
      }
      timer = window.setTimeout(tick, Math.max(200, dwellMs));
    };
    timer = window.setTimeout(tick, Math.max(200, dwellMs));
    return () => window.clearTimeout(timer);
  }, [enabled, dwellMs, bodyRef]);
}
