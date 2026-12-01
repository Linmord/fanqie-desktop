import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ComicImage, ComicMode } from '@/types';

/**
 * 一张图该从哪读。
 *
 * 番茄自有漫画的图是 AES-256-GCM 密文，直接把 CDN 地址丢给 <img> 只会得到空白，
 * 所以本地没下载时也不能用 im.url，要走网关的 /comic-img/<md5>：由后端回源、解密、
 * 落盘后再吐出来。只有连 md5 都没有的（媒体库老数据）才直接用原地址。
 */
export function comicSrc(im: ComicImage): string {
  if (im.md5) {
    return im.local ? `/offline-img/${im.md5}` : im.gateway || `/comic-img/${im.md5}`;
  }
  return im.url;
}

/**
 * 一页漫画的 <img>。图片取不回来时不能一直挂着一个 502，
 * 换成一个能点的方块：点一下让父级重新打开本话（补章级密钥）。
 */
function ComicPage({ im, index, onRetry, width }: {
  im: ComicImage;
  index: number;
  onRetry?: () => void;
  /** 左右模式才需要限宽；上下模式由容器 max-width 管 */
  width?: number;
}) {
  const [failed, setFailed] = useState(false);
  // 换了一页（md5 变了）就把失败状态清掉，否则翻回来还是灰的
  useEffect(() => { setFailed(false); }, [im.md5]);

  if (failed) {
    return (
      <div className="comic-fail" onClick={onRetry} title="点一下重新获取这一话">
        <span>第 {index + 1} 页没取到</span>
        {onRetry && <span className="comic-fail-retry">点此重试</span>}
      </div>
    );
  }
  return (
    <img
      className="comic-img"
      src={comicSrc(im)}
      alt={`第 ${index + 1} 页`}
      loading="lazy"
      draggable={false}
      style={width && width > 0 ? { maxWidth: width } : undefined}
      onError={() => setFailed(true)}
    />
  );
}

/**
 * 判断这本书能不能左右翻。
 * 优先用后端给的 comicLayout（来自 comic_book_type：1 只能上下，2 三种都行），
 * 老数据没有这个字段时按图片高宽比兜底：全是长条漫（高/宽 > 2）就只给上下模式。
 */
export function canTurnPages(images: ComicImage[], layout?: string): boolean {
  if (layout === 'all') return true;
  if (layout === 'vertical') return false;
  if (!images.length) return false;
  let tall = 0;
  for (const im of images) {
    if (im.width > 0 && im.height / im.width > 2) tall++;
  }
  return tall < images.length;
}

/** 上下模式：一条竖向长图流，鼠标滚轮 / 触摸滑动，底部显示第几张 / 共几张 */
function VerticalStrip({ images, width, onIndex, bodyRef, onRetry }: {
  images: ComicImage[];
  width: number;
  onIndex: (i: number) => void;
  /** 自动阅读要拿这个容器做 scrollBy */
  bodyRef?: React.MutableRefObject<HTMLDivElement | null>;
  onRetry?: () => void;
}) {
  const boxRef = useRef<HTMLDivElement | null>(null);
  const itemRefs = useRef<(HTMLDivElement | null)[]>([]);

  // 滚到哪张就报哪张：找最靠近视口顶部的那个
  useEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    const onScroll = () => {
      const top = box.getBoundingClientRect().top + 8;
      // 取「第一张还没滑出视口顶部」的图，也就是正在看的那张
      let best = itemRefs.current.length - 1;
      for (let i = 0; i < itemRefs.current.length; i++) {
        const el = itemRefs.current[i];
        if (el && el.getBoundingClientRect().bottom > top) { best = i; break; }
      }
      onIndex(Math.max(0, best));
    };
    box.addEventListener('scroll', onScroll, { passive: true });
    onScroll();
    return () => box.removeEventListener('scroll', onScroll);
  }, [onIndex, images.length]);

  return (
    <div
      className="comic-strip"
      ref={(el) => {
        boxRef.current = el;
        if (bodyRef) bodyRef.current = el;
      }}
    >
      <div className="comic-strip-inner" style={width > 0 ? { maxWidth: width } : undefined}>
        {images.map((im, i) => (
          <div
            key={im.md5 || i}
            className="comic-img-wrap"
            ref={(el) => { itemRefs.current[i] = el; }}
            style={{ aspectRatio: im.width > 0 && im.height > 0 ? `${im.width} / ${im.height}` : undefined }}
          >
            <ComicPage im={im} index={i} onRetry={onRetry} />
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * 左右模式：屏上并排三张（前 / 当前 / 后），拖动时整条跟着手指走，
 * 松手按方向滑到隔壁那张——和 App 里的手感一致。
 *
 * 日漫：下一页在右边，手指往左划；
 * 普通：反过来，下一页在左边，手指往右划。
 */
function PagedComic({ images, width, mode, index, onIndex, onEdge, onRetry }: {
  images: ComicImage[];
  width: number;
  mode: ComicMode;
  index: number;
  onIndex: (i: number) => void;
  onRetry?: () => void;
  /** 翻过首尾时切章：1 下一章，-1 上一章 */
  onEdge: (dir: 1 | -1) => void;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  // offset 是相对「当前页居中」的位移：拖动时跟手，松手后归零
  const [offset, setOffset] = useState(0);
  const [turning, setTurning] = useState(false);
  const startRef = useRef<{ x: number; y: number; lock: null | 'x' | 'y' } | null>(null);
  const turnTimer = useRef(0);

  // 下一页在轨道哪一侧：日漫在右(+1)，普通在左(-1)
  const nextSide = mode === 'normal' ? -1 : 1;
  // 手指位移乘上这个符号为正，就是「想翻下一页」
  const swipeSign = -nextSide;

  const flip = useCallback((dir: 1 | -1) => {
    const next = index + dir;
    if (next < 0) { onEdge(-1); return; }
    if (next >= images.length) { onEdge(1); return; }
    onIndex(next);
  }, [index, images.length, onIndex, onEdge]);

  useEffect(() => () => window.clearTimeout(turnTimer.current), []);

  // 方向键沿用「右=下一张」的直觉，只是左右模式的含义反过来
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowRight') { e.preventDefault(); flip((nextSide === 1 ? 1 : -1) as 1 | -1); }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); flip((nextSide === 1 ? -1 : 1) as 1 | -1); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [flip, nextSide]);

  const boxWidth = () => boxRef.current?.clientWidth || window.innerWidth || 1;

  // 滑过去再落页码：先让整条移到隔壁那张，到位后再把 index 推进一格、
  // 同时把偏移清零（这一帧不要过渡，否则会看到它往回弹）
  const slideTo = useCallback((dx: number) => {
    const wantNext = dx * swipeSign > 0;
    const dist = Math.abs(dx);
    const limit = Math.min(boxWidth() * 0.2, 60);
    if (dist < limit) {
      setTurning(true);
      setOffset(0);
      turnTimer.current = window.setTimeout(() => setTurning(false), 220);
      return;
    }
    const dir: 1 | -1 = wantNext ? 1 : -1;
    // 目标位：下一页在 nextSide 那一格，所以整条要滑到 nextSide 个屏宽
    setTurning(true);
    setOffset(dir * nextSide * boxWidth());
    turnTimer.current = window.setTimeout(() => {
      // 先把页码推过去、同时关掉过渡，再让偏移归零：
      // 这一帧里轨道里的三张已经换成新的了，看不出跳动
      flip(dir);
      setTurning(false);
      setOffset(0);
    }, 260);
  }, [flip, images.length, index, nextSide, swipeSign]);

  const onDown = (e: React.PointerEvent) => {
    if (turning) return;
    window.clearTimeout(turnTimer.current);
    startRef.current = { x: e.clientX, y: e.clientY, lock: null };
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
  };

  const onMove = (e: React.PointerEvent) => {
    const s = startRef.current;
    if (!s) return;
    const dx = e.clientX - s.x;
    const dy = e.clientY - s.y;
    if (!s.lock) {
      // 先动到 8px 才判断方向，横向拖动才吃手势，竖向留给别的
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
      s.lock = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
    }
    if (s.lock !== 'x') return;
    // 已经在首尾还继续往外拖，阻尼一下，手感更像翻到头的书
    const atStart = index <= 0 && dx * swipeSign < 0;
    const atEnd = index >= images.length - 1 && dx * swipeSign > 0;
    setOffset(atStart || atEnd ? dx * 0.35 : dx);
  };

  const onUp = (e: React.PointerEvent) => {
    const s = startRef.current;
    startRef.current = null;
    if (!s || s.lock !== 'x') { setOffset(0); return; }
    slideTo(e.clientX - s.x);
  };

  // 轨道三格：左 / 中 / 右。哪一格是「下一页」由 nextSide 决定，
  // 日漫下一页在右，普通模式下一页在左。
  const leftIdx = index + (nextSide === 1 ? -1 : 1);
  const rightIdx = index + (nextSide === 1 ? 1 : -1);
  const cells = [leftIdx, index, rightIdx];
  const im = images[Math.min(Math.max(index, 0), images.length - 1)];
  if (!im) return null;
  return (
    <div
      className="comic-paged"
      ref={boxRef}
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={onUp}
    >
      <div
        className="comic-track"
        style={{
          // 轨道是三格宽，中间那格居中 = 左移三分之一
          transform: `translateX(calc(-33.3333% + ${offset}px))`,
          transition: turning ? 'transform 240ms cubic-bezier(0.22, 0.61, 0.36, 1)' : 'none',
        }}
      >
        {cells.map((ci, k) => {
          const cell = images[ci];
          return (
            <div className="comic-slide" key={k}>
              {cell ? (
                <ComicPage im={cell} index={ci} onRetry={onRetry} width={width} />
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** 一章漫画：按 comicMode 选排版，页码交给外面显示 */
const ComicView = memo(function ComicView({ images, mode, width, index, onIndex, onEdge, bodyRef, onRetry }: {
  images: ComicImage[];
  mode: ComicMode;
  width: number;
  index: number;
  onIndex: (i: number) => void;
  onEdge: (dir: 1 | -1) => void;
  bodyRef?: React.MutableRefObject<HTMLDivElement | null>;
  /** 图片取不回来时，让父级重新拉一次本章正文补密钥 */
  onRetry?: () => void;
}) {
  // 换章时把滚动位置拉回顶部，不然接着上一章的位置往下滑
  const boxKey = useMemo(() => images[0]?.md5 || '', [images]);
  useLayoutEffect(() => {
    onIndex(0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boxKey]);

  if (!images.length) return <div className="loading">本章没有图片</div>;
  if (mode === 'vertical') {
    return <VerticalStrip images={images} width={width} onIndex={onIndex} bodyRef={bodyRef} onRetry={onRetry} />;
  }
  return (
    <PagedComic
      images={images}
      width={width}
      mode={mode}
      index={index}
      onIndex={onIndex}
      onEdge={onEdge}
      onRetry={onRetry}
    />
  );
});

export default ComicView;

/** 页数提示：漫画阅读时压在底部中间 */
export function ComicPageHint({ index, total }: { index: number; total: number }) {
  const [shown, setShown] = useState(true);
  useEffect(() => {
    setShown(true);
    const t = window.setTimeout(() => setShown(false), 1800);
    return () => window.clearTimeout(t);
  }, [index]);
  return (
    <div className={`comic-hint${shown ? ' show' : ''}`}>
      {Math.min(index + 1, total)} / {total}
    </div>
  );
}
