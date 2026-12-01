import { useEffect, useRef } from 'react';
import type { ComicMode } from '@/types';

/**
 * 自动阅读：每停留 dwellMs 就把内容往前推一步。漫画和小说共用这一套。
 *
 * 优先级：onStep > onNextPage > 上下滚一屏。
 * - 漫画的 onStep 由排版组件提供：纵向滚到下一张图的顶部、横向走完整翻页动画。
 * - 小说的 onNextPage 是翻页模式下的翻页（走 PagedView 的 flip，和点按一样有动画）。
 * - 剩下的是小说的滚动模式：滚大半屏而不是整屏，留一点上文。
 * 推不动了（最后一张 / 滚到底 / 最后一页）就 onNextChapter 换下一章。
 * 已经到全书最后一章就调 onEnd，让调用方把开关关掉，不要空转。
 * dwellMs 变了会重建定时器，拖动速度滑杆立刻生效。
 * 用户自己滚轮 / 滑动 / 按方向键时由调用方暂停，这里不管。
 */
export function useAutoRead({ enabled, mode, dwellMs, bodyRef, resetKey, onStep, onNextPage, onNextChapter, onEnd }: {
  enabled: boolean;
  mode: ComicMode;
  dwellMs: number;
  /** 上下模式要滚的那个容器 */
  bodyRef: React.RefObject<HTMLElement | null>;
  /** 换章时变一下（传章节 id）：同一章的容器 DOM 会复用，靠它重置进度判断 */
  resetKey?: string;
  /** 排版组件推出的「往下一步」，返回 false 表示已经到头 */
  onStep?: () => boolean;
  /** 推一页（小说的翻页模式走这个）；不需要就传 undefined */
  onNextPage?: () => void;
  /** 到头了就换下一章 */
  onNextChapter?: () => void;
  /** 全书到头了：调用方该把开关关掉，停下来 */
  onEnd?: () => void;
}) {
  // 回调放 ref 里，避免每次渲染重建定时器把节奏打乱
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
  const keyRef = useRef(resetKey);
  keyRef.current = resetKey;

  useEffect(() => {
    if (!enabled) return;
    let timer = 0;
    let lastKey: string | undefined;
    // 这一章是否已经成功推过一步：容器刚换上来时还没撑开，
    // 一上来就判「到头」会连着跳过好几章
    let stepped = false;
    // 上一拍看到的内容高度：接章会让它变大，没变大才说明真的到底了
    let lastHeight = 0;
    // 连续几拍判定「到底且不再长高」
    let still = 0;
    /** 到头了：换下一章；换不动说明是全书最后一章，关掉开关 */
    const advance = () => {
      if (chapterRef.current) chapterRef.current();
      else endRef.current?.();
    };
    const tick = () => {
      const k = keyRef.current;
      if (k !== lastKey) {
        lastKey = k;
        stepped = false;
      }
      const step = stepRef.current;
      if (step) {
        // 漫画：排版组件知道自己下一张图在哪，滚过去 / 滑过去都比外面盲推自然
        if (step()) {
          stepped = true;
        } else if (stepped) {
          // 这一章看完了，换下一章；resetKey 会跟着变，下一拍从头算
          advance();
        } else {
          // 还没撑开就判到头，先记一次，下一拍再说
          stepped = true;
        }
      } else if (pageRef.current) {
        // 小说翻页模式：走和点按一样的翻页（带翻页动画），由组件在章末回调换章
        pageRef.current();
      } else if (modeRef.current === 'vertical') {
        const body = bodyRef.current;
        if (body) {
          const atBottom = body.scrollTop + body.clientHeight >= body.scrollHeight - 8;
          // 小说的滚动流是连着的：下一章由页面自己接上来（滚到近底就 appendNext），
          // 所以这里不换章、只往前滚。到到底之后内容高度再不涨，才是真到全书尽头。
          // 要连续两拍确认：接章走网络，一拍之内没到货是常事，一下判死会把自动阅读误关
          if (atBottom && stepped && body.scrollHeight <= lastHeight) {
            still++;
            if (still >= 2) endRef.current?.();
          } else {
            if (!atBottom) still = 0;
            if (atBottom) stepped = true;
            lastHeight = body.scrollHeight;
            // 滚大半屏而不是整屏：留一点上下文，眼睛不用重新找位置
            body.scrollBy({ top: Math.max(120, body.clientHeight * 0.9), behavior: 'smooth' });
          }
        }
      }
      timer = window.setTimeout(tick, Math.max(200, dwellMs));
    };
    timer = window.setTimeout(tick, Math.max(200, dwellMs));
    return () => window.clearTimeout(timer);
  }, [enabled, dwellMs, bodyRef]);
}
