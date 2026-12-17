import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ComicImage, ComicMode, ComicViewMode } from '@/types';
import { COMIC_PRELOAD, COMIC_VIEWS } from './options';

/**
 * 一张图该从哪读。
 *
 * 番茄自有漫画的图是 AES-256-GCM 密文，直接把 CDN 地址丢给 <img> 只会得到空白，
 * 所以本地没下载时也不能用 im.url，要走网关的 /comic-img/<md5>：由后端回源、解密、
 * 落盘后再吐出来。只有连 md5 都没有的（媒体库老数据）才直接用原地址。
 */
export function comicSrc(im: ComicImage): string {
  if (im.md5) {
    return im.local ? '/offline-img/' + im.md5 : im.gateway || '/comic-img/' + im.md5;
  }
  return im.url;
}

/**
 * 连读条上的一页。
 *
 * 以前一屏只放「当前章」的图，滑到章末就得整章换掉，所以必须跳回第一章的第一张——
 * 用户看到的就是画面突然闪回开头。现在几章的图拼成同一条，跨章不断流，
 * 所以每一页都得记住自己属于哪一章。
 */
export interface ComicPageItem {
  /** 跨章唯一，React key 和锚点定位都用它 */
  key: string;
  chapterId: string;
  chapterTitle: string;
  /** 本章第几张（0 起） */
  page: number;
  /** 本章共几张 */
  total: number;
  im: ComicImage;
}

/**
 * 一页漫画的 <img>。图片取不回来时不能一直挂着一个 502，
 * 换成一个能点的方块：点一下让父级重新打开本话（补章级密钥）。
 */
function ComicPage({ im, label, onRetry, width, onReady, eager }: {
  im: ComicImage;
  /** 页码文案，按章内的序号算 */
  label: number;
  onRetry?: () => Promise<void> | void;
  /** 左右模式才需要限宽；上下模式由容器 max-width 管 */
  width?: number;
  /** 图片加载完通知父级重新量一遍宽度，左右模式靠真实宽度排版 */
  onReady?: () => void;
  /**
   * 预载：轨道上排在当前页旁边的几张不在视口里，lazy 不一定会真的去下载，
   * 等用户拖到那儿才是空白。这些格子改成 eager，先下回来备着。
   */
  eager?: boolean;
}) {
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [retrying, setRetrying] = useState(false);
  // 换图或父级刷新出新的回源地址后，把失败状态清掉重新加载。
  useEffect(() => { setFailed(false); }, [im.md5, im.url, im.originUrl, im.local, im.gateway]);

  const retry = async () => {
    if (retrying) return;
    setRetrying(true);
    try {
      await onRetry?.();
    } finally {
      setAttempt((v) => v + 1);
      setFailed(false);
      setRetrying(false);
    }
  };

  if (failed) {
    return (
      <button
        type="button"
        className="comic-fail"
        onClick={(e) => {
          e.stopPropagation();
          void retry();
        }}
        disabled={retrying}
        title="重新获取图片源并加载这一页"
      >
        <span className="comic-fail-art" aria-hidden="true">{label}</span>
        <span className="comic-fail-title">第 {label} 页暂未取到</span>
        <span className="comic-fail-retry">{retrying ? '正在重新获取…' : '点击重试'}</span>
      </button>
    );
  }
  const baseSrc = comicSrc(im);
  const retrySrc = attempt > 0 && (baseSrc.startsWith('/comic-img/') || baseSrc.startsWith('/offline-img/'))
    ? baseSrc + (baseSrc.includes('?') ? '&' : '?') + 'retry=' + attempt
    : baseSrc;
  return (
    // 带上 intrinsic 宽高是必需的：只给 CSS 的 max-height/max-width 时，浏览器要等解码完
    // 才知道这张图占多大，那段时间这一格的宽度是 0，轨道按 0 算平移量就会跳一下。
    // 有了 width/height，布局立刻按比例占好位，解码完只是把像素画进去。
    <img
      className="comic-img"
      src={retrySrc}
      alt={'第 ' + label + ' 页'}
      width={im.width > 0 ? im.width : undefined}
      height={im.height > 0 ? im.height : undefined}
      loading={eager ? 'eager' : 'lazy'}
      // 这里不要加 decoding="async"：翻页后 React 会把这几格按 key 重排，
      // 异步解码允许浏览器跳过「这一帧还没解完」的图，画出来就是一片白。
      // 同步解码最多让那一帧晚一点点，比闪白好得多。
      draggable={false}
      style={width && width > 0 ? { maxWidth: width } : undefined}
      onLoad={onReady}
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

/**
 * 上下模式：一条竖向长图流，鼠标滚轮 / 触摸滑动，底部显示第几张 / 共几张。
 *
 * 几章的图在同一条流里，所以换章不再把滚动位置推回顶部：内容在上下两头增删时，
 * 靠「视口顶部那张图离容器顶多远」这个锚点把 scrollTop 补回去，看起来就没动过。
 */
function VerticalStrip({ pages, width, zoom, index, settled, onIndex, onRetry, bodyRef, advanceRef }: {
  pages: ComicPageItem[];
  width: number;
  /** 阅读缩放：铺满时按百分比收窄，定了宽度时直接乘倍数 */
  zoom?: number;
  /** 连读条上当前是第几张（父级按章跟踪，这里只用来在裁章后重新定位） */
  index: number;
  /**
   * index 是不是条上真能找到的那一页。
   *
   * 点了下一章但那一话还在下载、没进条时，父级算出来的 index 只能落在条的一端，
   * 那不是用户想去的位置，不能按它滚，否则画面会被拽到条头。
   */
  settled: boolean;
  onIndex: (i: number) => void;
  onRetry?: (chapterId: string) => Promise<void> | void;
  /** 自动阅读要拿这个容器做 scrollBy */
  bodyRef?: React.MutableRefObject<HTMLDivElement | null>;
  /** 把「滚到下一张图」交给外面：一步正好停在一张图的开头，不会把一张图拦腰截断 */
  advanceRef?: React.MutableRefObject<(() => boolean) | null>;
}) {
  const boxRef = useRef<HTMLDivElement | null>(null);
  const itemRefs = useRef<(HTMLDivElement | null)[]>([]);
  // 视口顶部是哪张图、离容器顶多远。上面接了新章 / 下面被裁掉时靠它补滚动位置
  const anchorRef = useRef<{ key: string; top: number } | null>(null);
  /**
   * 上一次「我们自己滚出来」的那一页的 key。
   *
   * 换上一章 / 下一章、目录跳章这几种情况，index 是外面改的，条上的位置必须跟着滚过去；
   * 而接章、裁章、自己滑动引起的 index 变化，得靠锚点把画面原地钉住。
   * 这两种都用 index 触发 effect，只能靠「这页是不是我报上去的」来区分。
   */
  const reportedKeyRef = useRef('');

  /** 现在正在看第几张（视口顶部那张） */
  const currentIdx = useCallback(() => {
    const box = boxRef.current;
    const els = itemRefs.current;
    if (!box || !els.length) return -1;
    const top = box.getBoundingClientRect().top + 8;
    for (let i = 0; i < els.length; i++) {
      const el = els[i];
      if (el && el.getBoundingClientRect().bottom > top) return i;
    }
    return els.length - 1;
  }, []);

  // 滚到哪张就报哪张，顺手记下锚点
  useEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    const onScroll = () => {
      const i = currentIdx();
      if (i < 0) return;
      const el = itemRefs.current[i];
      const top = box.getBoundingClientRect().top;
      const key = pages[i]?.key || '';
      if (el) anchorRef.current = { key, top: el.getBoundingClientRect().top - top };
      reportedKeyRef.current = key;
      onIndex(i);
    };
    box.addEventListener('scroll', onScroll, { passive: true });
    onScroll();
    return () => box.removeEventListener('scroll', onScroll);
  }, [onIndex, pages, currentIdx]);

  // 位置：要么「外面让去的」，要么「内容变了要补回去」
  useLayoutEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    // 上一章 / 下一章 / 目录跳章：index 被外面挪到我们没报过的一页，滚过去。
    // 不能往下走锚点还原——条上的内容一点没变，还原完画面纹丝不动，按钮看着就像没反应。
    const idxKey = settled ? (pages[index]?.key || '') : '';
    if (idxKey && idxKey !== reportedKeyRef.current) {
      const cell = itemRefs.current[index];
      // 滚到「块」而不是「图」：块里还包着跨章时那句章节标题，落到图上就把它顶出视野了
      const el = cell?.parentElement ?? cell;
      if (el) {
        const top = box.getBoundingClientRect().top;
        box.scrollTop += el.getBoundingClientRect().top - top;
        reportedKeyRef.current = idxKey;
        // 锚点要按「图」重新量：上面可能还压着一句章节标题，写 0 会让下次接章时差出它那一截
        const cellTop = cell ? cell.getBoundingClientRect().top - box.getBoundingClientRect().top : 0;
        anchorRef.current = { key: idxKey, top: cellTop };
        return;
      }
    }
    // 内容变了：接上/裁掉章时把滚动位置补回来，锚点那页要是被卸载了就落到目标页顶部
    const a = anchorRef.current;
    const ai = a ? pages.findIndex((p) => p.key === a.key) : -1;
    if (ai >= 0) {
      const el = itemRefs.current[ai];
      if (!el) return;
      const now = el.getBoundingClientRect().top - box.getBoundingClientRect().top;
      const delta = now - (a ? a.top : 0);
      if (Math.abs(delta) > 1) box.scrollTop += delta;
      return;
    }
    // 锚点没了（前面裁章 / 换书）：回到当前页顶部，绝不能傻回 0 把用户甩回第一章
    const target = itemRefs.current[Math.min(Math.max(index, 0), pages.length - 1)];
    anchorRef.current = null;
    if (target) box.scrollTop += target.getBoundingClientRect().top - box.getBoundingClientRect().top;
  }, [pages, index, settled]);

  useEffect(() => { itemRefs.current.length = pages.length; }, [pages.length]);

  // 自动阅读推一步：滚到下一张图的开头。连读条上没有下一张了才返回 false
  useEffect(() => {
    if (!advanceRef) return;
    advanceRef.current = () => {
      const box = boxRef.current;
      const els = itemRefs.current;
      if (!box || !els.length) return false;
      const cur = currentIdx();
      const next = els[cur + 1];
      if (!next) return false;
      const top = box.getBoundingClientRect().top;
      box.scrollTo({ top: box.scrollTop + (next.getBoundingClientRect().top - top), behavior: 'smooth' });
      return true;
    };
    return () => { if (advanceRef) advanceRef.current = null; };
  }, [advanceRef, pages, currentIdx]);

  return (
    <div
      className="comic-strip"
      ref={(el) => {
        boxRef.current = el;
        if (bodyRef) bodyRef.current = el;
      }}
    >
      <div
        className="comic-strip-inner"
        style={zoom && zoom !== 1
          ? (width > 0
            ? { maxWidth: Math.round(width * zoom) }
            : { width: Math.round(zoom * 100) + '%' })
          : (width > 0 ? { maxWidth: width } : undefined)}
      >
        {pages.map((p, i) => (
          <div key={p.key} className="comic-page-block">
            {/* 跨章连读时标一下这是哪一话的开头，不然一路滑下去分不清换没换章 */}
            {p.page === 0 && <div className="comic-chapter-sep">{p.chapterTitle}</div>}
            <div
              className="comic-img-wrap"
              ref={(el) => { itemRefs.current[i] = el; }}
              style={{ aspectRatio: p.im.width > 0 && p.im.height > 0 ? p.im.width + ' / ' + p.im.height : undefined }}
            >
              <ComicPage
                im={p.im}
                label={p.page + 1}
                onRetry={() => onRetry?.(p.chapterId)}
              />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/** 相邻两页之间的缝隙（px）。轨道、校正、翻页步长都用这一个数，改一处就够。
 *  漫画页本身带白边，页与页再留缝就成了中间一条大空白，所以贴紧排。 */
const COMIC_GAP = 0;

/** 一次翻页动画的时长（ms）。自动阅读和手划共用，两边手感才一致 */
const COMIC_TURN_MS = 340;

/**
 * 左右模式在轨道上铺多宽：当前页左右各铺 side 张。
 *
 * 屏上真正看得见的只有「当前 + 左右各一张」，但手指一甩能连翻好几张，
 * 只备一张的话甩得快就会翻到还没下载完的空白页。铺多少由设置里的
 * 「预载」决定（1–30 张，30 张差不多是往后两话的量）。
 *
 * 为什么要做成可调：铺得越多滑动越顺，但每一个铺上去的格子都是一个
 * 真实的 <img>，都要占带宽和内存。低配机器上铺满两话可能反而卡，
 * 所以给用户自己调，默认还是温和的 2 张。
 */
const PRELOAD_FALLBACK = COMIC_PRELOAD.fallback;

/**
 * 轨道上真正铺出来的格子：当前页左右各 2 张。
 *
 * 铺得越多并不会让画面更顺，反而会让画面闪一下：每个格子都是一张 488px 宽的图，
 * 它们全在同一个合成层里排成一条，预载 30 张时整条能到 15000px 以上，
 * 越过显卡纹理上限之后，浏览器每次翻页都要重画整层，屏上就闪一下白。
 * 所以轨道固定 5 格；往后多备的图走下面那个 new Image() 预热，不占合成层。
 */
const RENDER_SIDE = 2;
const RENDER_CELLS = RENDER_SIDE * 2 + 1;

/**
 * 视野里有几张：自然 1（跟手一格一格走），双页 2，三页 3。
 *
 * 「双页 / 三页」不是把两张图拼成一页，而是把容器宽度等分成 N 份，
 * 一屏正好装下 N 页，一次翻页跳过整屏（ABCD → CDEF → EFGH）。
 * 好处是不管原始图片多宽多窄，版面始终是齐的。
 */
function viewPages(view?: ComicViewMode): number {
  return COMIC_VIEWS.find((v) => v.value === view)?.pages ?? 1;
}

/**
 * 预载过的图。
 *
 * key 是最终请求地址，值里攥着那个 Image 对象——**引用不能松手**：
 * 一松手 GC 把节点收走，浏览器就当这张图没人要了，effect 下次跑起来会重新发起请求。
 * 上限只是防止长长时间翻书把内存吃掉，从最早的开始丢（那些多半已经进 HTTP 缓存了）。
 */
const PRELOAD_CACHE_MAX = 120;
const preloaded = new Map<string, { node: HTMLImageElement; complete: boolean }>();

/** 超上限就丢最早的几张；只丢已经下完的，还在飞的留着 */
function prunePreloaded() {
  if (preloaded.size <= PRELOAD_CACHE_MAX) return;
  for (const [k, v] of preloaded) {
    if (preloaded.size <= PRELOAD_CACHE_MAX) break;
    if (v.complete) preloaded.delete(k);
  }
}

/**
 * 同时在飞的预载请求上限。
 *
 * 浏览器对同一个源只开 6 条连接，首页那几十张要是一次全丢进去，
 * 屏幕上真正要看的那 5 张反而排在预判的图后面等——刚打开一章时第一屏发白就是这个。
 * 留几条给轨道，剩下的排队慢慢来。
 */
const PRELOAD_CONCURRENCY = 4;
/** 待发的预载队列（存最终地址），按「离当前位置近、且优先朝阅读方向」排序 */
let preloadQueue: string[] = [];
let preloadActive = 0;

function pumpPreload() {
  while (preloadActive < PRELOAD_CONCURRENCY && preloadQueue.length > 0) {
    const src = preloadQueue.shift() as string;
    if (preloaded.has(src)) continue;
    const entry = { node: new Image(), complete: false };
    preloadActive++;
    const done = () => {
      preloadActive--;
      pumpPreload(); // 腾出位子，接着补
    };
    entry.node.decoding = 'async';
    entry.node.onload = () => { entry.complete = true; done(); };
    entry.node.onerror = () => { preloaded.delete(src); done(); };
    preloaded.set(src, entry);
    entry.node.src = src;
  }
}

/**
 * 左右模式：屏上并排三张（前 / 当前 / 后），拖动时整条跟着手指走，
 * 松手滑到隔壁那张——和 App 里的手感一致。
 *
 * 日漫：下一页在左边，手指往右划（从右往左读）；
 * 普通：反过来，下一页在右边，手指往左划。
 *
 * 排版不按「一格一屏」来了：一格一屏的话竖版漫画在宽屏上左右各留几百像素空白，
 * 相邻两页中间能空出一整屏。现在每格宽度 = 图片实际显示宽度，三张紧挨着排，
 * 再把整条平移 (前页宽 → 当前页居中) 的距离，两页之间只剩 COMIC_GAP。
 *
 * 连读的图不分章：下一页就是连读条上的下一张，章与章的交界处也一样滑过去，
 * 不会在章末把整话换成下一话的第一张。
 */
function PagedComic({ pages, width, zoom, mode, view, index, onIndex, onMore, onRetry, advanceRef, preload }: {
  pages: ComicPageItem[];
  width: number;
  /** 阅读缩放：图片的可用高度和自然模式限宽都乘这个倍数 */
  zoom?: number;
  mode: ComicMode;
  /** 视野：自然 / 双页 / 三页 */
  view?: ComicViewMode;
  index: number;
  onIndex: (i: number) => void;
  /** 连读条上也没有下一页了：让外面接更多章 */
  onMore: (dir: 1 | -1) => void;
  onRetry?: (chapterId: string) => Promise<void> | void;
  /** 把「翻一页」交给外面：自动阅读不直接改页码，而是走同一条滑动动画 */
  advanceRef?: React.MutableRefObject<(() => boolean) | null>;
  /** 两侧各铺几张，来自设置里的「预载」 */
  preload?: number;
}) {
  // 两侧各铺几张：夹一遍，防止老存档或手改配置传进来离谱的数。
  // 下限是 1：左右各留一张是滑动翻页动画的前提，只留当前页就只能硬切了
  const side = Math.max(COMIC_PRELOAD.min, Math.min(COMIC_PRELOAD.max, Math.round(preload ?? PRELOAD_FALLBACK)));
  // 一屏几张：1 是自然（每格宽度 = 图片实际宽度），2/3 是固定视野等分屏宽
  const perView = viewPages(view);
  // 轨道铺几格。自然沿用 5 格；固定视野按「前后各留一整屏」铺，
  // 这样翻页动画要滑进来的那一屏早就排好了，滑到一半不会露白
  const cellCount = perView > 1 ? perView * 5 : RENDER_CELLS;
  const boxRef = useRef<HTMLDivElement>(null);
  const slideRefs = useRef<(HTMLDivElement | null)[]>([]);
  // offset 是相对「当前页居中」的位移：拖动时跟手，松手后归零
  const [offset, setOffset] = useState(0);
  // 容器宽度 + 轨道上每一格的实际显示宽度，用来算平移量和翻页步长。
  // perView 一起存进来：换视野方式时宽度来源整个变了（量出来 vs 等分算出来），
  // 不记这个的话切档时会被上一次的几何骗一下。
  const [geo, setGeo] = useState<{ cw: number; perView: number; ws: number[] }>({ cw: 0, perView: 1, ws: [] });
  // 拖拽 / 翻页动画期间的基准位移。动画一起跑就把它钉死，
  // 量宽、图片解码、容器尺寸变化都不许再改——一改，目标位移就被改写，
  // 连着几次在眼里就是画面来回抖、闪屏。
  const [frozenBase, setFrozenBase] = useState<number | null>(null);
  const busyRef = useRef(false);
  const baseRef = useRef(0);
  const trackRef = useRef<HTMLDivElement>(null);
  // 动画期间冻住的基准；animateOffset 每帧要用它，所以必须能同步读到
  const frozenRef = useRef<number | null>(null);
  // 手指当前的偏移量。翻页动画要从「手指停的位置」接着走，
  // 不能从 0 起——从 0 起等于先把画面拽回正中再滑，肉眼就是先跳一下。
  const offsetRef = useRef(0);
  const startRef = useRef<{ x: number; y: number; lock: null | 'x' | 'y' } | null>(null);
  const suppressClickRef = useRef(false);
  // 位移动画自己用 requestAnimationFrame 逐帧推，不走 CSS transition。
  // 走 CSS 的话，动画期间只要目标值被重算一次（量宽、图片解码、React 重渲染），
  // 浏览器就会「从当前位置以新目标重新起跑 340ms」，快速连翻时叠起来就是重度闪屏。
  // 自己算就没有「目标」这个概念了，每帧一个确定的位置，谁也改不了。
  const rafRef = useRef(0);
  const animRef = useRef<{ from: number; to: number; t0: number; done: () => void } | null>(null);
  // 动画飞行中：用它拦重复触发（state 更新是异步的）
  const turningRef = useRef(false);

  // 裁章 / 接章的那一瞬间页码可能越界，先夹住，别让整块白屏
  const safeIndex = Math.min(Math.max(index, 0), Math.max(pages.length - 1, 0));

  // 下一页在轨道哪一侧：日漫在左(-1)，普通在右(+1)。
  // 日漫从右往左读，下一页排在当前页左边，手指往右拨才翻过去；
  // 普通（欧美/国产习惯）反过来，下一页在右边，往左拨。
  const nextSide = mode === 'manga' ? -1 : 1;
  // 手指位移乘上这个符号为正，就是「想翻下一页」
  const swipeSign = -nextSide;
  // 当前页在轨道上的列号。日漫下一屏排在左边，所以要从右侧起排，
  // 不然一翻就滑出轨道外了
  // 固定视野：当前屏摆在轨道中间，前后各留两整屏。
  // 只留一屏时，翻页动画滑进去的那一屏正好是轨道尽头，
  // 接章 / 接图一慢就露白——这是双页三页才会闪、自然模式不闪的根本差别。
  const origin = perView > 1 ? (nextSide === 1 ? perView * 2 : perView * 3 - 1) : RENDER_SIDE;

  const measure = useCallback(() => {
    const box = boxRef.current;
    if (!box) return;
    // 动画进行中不重量：详见 frozenBase 那段注释
    if (busyRef.current) return;
    const cw = box.clientWidth;
    // 还没上屏（宽度 0）就别写几何：写进去就是一屏 1px 的格子，第一帧整条挤成一点
    if (!cw) return;
    // 固定视野：每格宽度由容器等分算出来，根本不用量——
    // 量出来的值会随图片解码变化，那样一屏里几张图宽窄不一，版面就是歪的
    if (perView > 1) {
      const each = Math.max(1, (cw - COMIC_GAP * (perView - 1)) / perView);
      setGeo((prev) => {
        if (prev.cw === cw && prev.perView === perView) return prev;
        return { cw, perView, ws: Array.from({ length: cellCount }, () => each) };
      });
      return;
    }
    const ws: number[] = [];
    for (let k = 0; k < RENDER_CELLS; k++) {
      const el = slideRefs.current[k];
      ws.push(el ? el.getBoundingClientRect().width : 0);
    }
    setGeo((prev) => {
      // 量到 0 就沿用上一轮的值：0 宽会让整条平移量算错，宁可慢半拍也别跳
      const fixed = ws.map((v, i) => (v > 0 ? v : prev.ws[i] || 0));
      if (prev.cw === cw && prev.perView === perView && prev.ws.length === fixed.length && prev.ws.every((v, i) => v === fixed[i])) return prev;
      return { cw, perView, ws: fixed };
    });
  }, [perView, cellCount]);

  // 换页 / 换宽度 / 图加载完，都要重量一遍
  useLayoutEffect(() => { measure(); }, [measure, safeIndex, mode, width, pages.length]);
  useEffect(() => {
    const box = boxRef.current;
    if (!box || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => measure());
    ro.observe(box);
    return () => ro.disconnect();
  }, [measure]);

  // 固定视野一次跨一整屏：双页 +2、三页 +3，自然模式还是 +1
  const flip = useCallback((dir: 1 | -1) => {
    const next = safeIndex + dir * perView;
    // 连读条到头了：让外面去接下一章，画面先停在这张
    if (next < 0 || next >= pages.length) { onMore(dir); return; }
    onIndex(next);
  }, [safeIndex, pages.length, onIndex, onMore, perView]);

  useEffect(() => () => {
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    animRef.current = null;
    turningRef.current = false;
  }, []);

  // 轨道之外那些「预载」的图：不进 DOM，只用 new Image() 提前拉一遍。
  // 拉过的图躺在浏览器缓存里，滑到它时不会白一下，而合成层宽度完全不受影响。
  //
  // 这里必须自己攥着 Image 对象：以前把 node 塞进一个局部数组、函数返回就清空，
  // GC 一收，浏览器认为这张图没人要了，下一次 effect 重跑又从头请求一遍——
  // 表现就是同一张图被后台反复预载（而且是还没下完的时候就被重新发起）。
  // 换成模块级 Map 后，同一个 src 只会有一次在飞。
  const pagesRef = useRef(pages);
  pagesRef.current = pages;
  useEffect(() => {
    const all = pagesRef.current;
    // 排队的顺序就是抓取的顺序，所以要自己想清「先要哪张」：
    //   1. 轨道外面紧挨着的先要（下一张马上就可能滑到）
    //   2. 同距离时优先阅读方向（往前看的人远多于往回翻）
    //   3. 由近及远
    // 以前是按 off 从 -side 扫到 +side，等于把往回翻的几十张排在前面，
    // 用户往前滑时反而要等它们下完。方向感一改，手感差别很明显。
    const cands: { off: number; src: string }[] = [];
    // 固定视野一屏就是好几页，轨道上「已经铺着」的范围也跟着变宽
    // 轨道上铺着的不再预载：固定视野现在是前后各两屏
    const onTrack = perView > 1 ? perView * 2 : RENDER_SIDE;
    for (let off = -side * perView; off <= side * perView; off++) {
      if (Math.abs(off) <= onTrack) continue; // 轨道上已经铺着了
      const i = safeIndex + off;
      if (i < 0 || i >= all.length) continue;
      const src = comicSrc(all[i].im);
      if (preloaded.has(src)) continue; // 拉过或在飞
      cands.push({ off, src });
    }
    cands.sort((a, b) => {
      const fa = a.off * nextSide > 0 ? 0 : 1; // 阅读方向那侧排前面
      const fb = b.off * nextSide > 0 ? 0 : 1;
      if (fa !== fb) return fa - fb;
      return Math.abs(a.off) - Math.abs(b.off);
    });
    // 队列整条换掉：位置已经变了，旧的顺序作废。
    // 已经在飞的不受影响（它们靠自己 onload 回填），只是不会再补发旧位置的图。
    preloadQueue = cands.map((c) => c.src);
    pumpPreload();
    prunePreloaded();
  }, [safeIndex, side, pages.length, nextSide, perView]);

  const boxWidth = () => boxRef.current?.clientWidth || window.innerWidth || 1;

  // 一帧一帧把位移从 from 推到 to，推完调 done。
  // 用 ease-out 三次曲线，手感接近原来那条 cubic-bezier(0.22, 0.61, 0.36, 1)。
  const animateOffset = useCallback((from: number, to: number, done: () => void) => {
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    const t0 = performance.now();
    animRef.current = { from, to, t0, done };
    const step = () => {
      const a = animRef.current;
      if (!a) return;
      const k = Math.min(1, (performance.now() - a.t0) / COMIC_TURN_MS);
      const e = 1 - Math.pow(1 - k, 3);
      // 直接写到元素上，不经过 React state：
      // 每帧 setState 会重渲染整棵树，60fps 下反而更容易掉帧
      const track = trackRef.current;
      if (track) {
        track.style.transform = 'translate3d(' + ((frozenRef.current ?? 0) + a.from + (a.to - a.from) * e) + 'px, 0, 0)';
      }
      if (k < 1) { rafRef.current = requestAnimationFrame(step); return; }
      rafRef.current = 0;
      animRef.current = null;
      done();
    };
    rafRef.current = requestAnimationFrame(step);
  }, []);

  // 翻一页：先让整条带着动画滑到隔壁那张，到位后再落页码、偏移归零。
  // 手划松手、自动阅读、方向键全都走这一个函数，节奏才一致。
  const turn = useCallback((dir: 1 | -1) => {
    // 上一段滑动还在飞：直接丢掉这一次（不拦的话两段动画会互相覆盖起点）
    if (turningRef.current) return;
    // 越界判断和 flip 用同一套步长：固定视野一次跨一整屏
    const next = safeIndex + dir * perView;
    if (next < 0 || next >= pages.length) { onMore(dir); return; }
    // 要滑多远：固定视野是一整屏，自然模式是相邻两页中心之间的距离
    const curW = geo.ws[origin] || 0;
    // 固定视野翻一整屏（页码一次跳 perView 张），自然模式翻相邻两页中心距
    const step = perView > 1
      ? (curW > 0 ? perView * (curW + COMIC_GAP) : boxWidth())
      : (() => {
        const nbW = geo.ws[origin + (dir > 0 ? nextSide : -nextSide)] || 0;
        return curW > 0 ? (curW + nbW) / 2 + COMIC_GAP : boxWidth();
      })();
    turningRef.current = true;
    busyRef.current = true;
    // 把此刻的居中位移钉死，动画全程都用它：量宽 / 图片解码 / 容器变化一律不算数
    const frozen = baseRef.current;
    frozenRef.current = frozen;
    setFrozenBase(frozen);
    // 下一页在 nextSide 那一侧，要把整条往反方向推 step 才轮到它居中。
    // 起点取手指当下停着的位置，动画才接得上（直接在原地续着滑走）。
    animateOffset(offsetRef.current, -dir * nextSide * step, () => {
      // 到位这一帧，同一批里做三件事：落页码、偏移归零、解冻回基准。
      // 这三件事必须一起提交——分开做会出现「旧基准 + 新页码」或
      // 「旧偏移 + 新基准」的中间帧，那就是肉眼看到的那下闪。
      // 位置的最终写入交给下面那个 useLayoutEffect（命令式，不经 style 属性），
      // React 会在浏览器绘制前把它写进 DOM，所以这一帧看到的就是新页居中的位置。
      flip(dir);
      setOffset(0);
      setFrozenBase(null);
      frozenRef.current = null;
      turningRef.current = false;
      busyRef.current = false;
    });
  }, [animateOffset, flip, nextSide, safeIndex, pages.length, geo, onMore, origin, perView]);

  // 自动阅读从这里推页：走和手划一模一样的 turn，所以是滑过去的而不是"啪"地跳过去。
  // 连读条上还有下一张就一定能推，跨章也一样（下一页可能已经是下一话的第一张）。
  useEffect(() => {
    if (!advanceRef) return;
    advanceRef.current = () => {
      // 固定视野按「屏」判断：还剩不到一屏就交给外面接下一话
      if (safeIndex + perView > pages.length - 1) return false;
      turn(1);
      return true;
    };
    return () => { if (advanceRef) advanceRef.current = null; };
  }, [advanceRef, turn, safeIndex, pages.length, perView]);

  const slideTo = useCallback((dx: number) => {
    const wantNext = dx * swipeSign > 0;
    const dist = Math.abs(dx);
    const limit = Math.min(boxWidth() * 0.12, 70);
    if (dist < limit) {
      // 没划够：弹回原位。跟着手指的偏移量也走同一个 rAF 动画，
      // 不然松手那一刻是从「手指位置」硬跳回中点，看着像断了
      busyRef.current = true;
      const frozen = baseRef.current;
      frozenRef.current = frozen;
      setFrozenBase(frozen);
      // 这里**不要**先把 offset 置 0：那会让 React 重渲染时把行内 transform
      // 写成「基准 + 0」＝直接跳回正中，再被 rAF 从手指位置接回来，就是一帧闪。
      // 偏移交给动画收尾时和 frozenBase 一起清，一批更新，中间没有过渡态。
      const from = offset;
      animateOffset(from, 0, () => {
        setOffset(0);
        setFrozenBase(null);
        frozenRef.current = null;
        busyRef.current = false;
      });
      return;
    }
    turn(wantNext ? 1 : -1);
  }, [animateOffset, turn, swipeSign, offset]);

  // 方向键沿用「右=下一张」的直觉，只是左右模式的含义反过来
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // 走 turn（带滑动动画）而不是 flip（瞬切）：瞬切会把整条从「当前页居中」
      // 直接跳到「下一页居中」，屏幕上那一帧是新位置、但新页的图可能还没解码好，
      // 看起来就是闪一下。快速连按时尤其明显。
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown' || e.key === 'PageDown') {
        e.preventDefault();
        turn((nextSide === 1 ? 1 : -1) as 1 | -1);
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp' || e.key === 'PageUp') {
        e.preventDefault();
        turn((nextSide === 1 ? -1 : 1) as 1 | -1);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [turn, nextSide]);

  const onDown = (e: React.PointerEvent) => {
    // 动画还在飞的这 340ms 里按住不跟手：截停到半路反而会跳。
    // 短到几乎察觉不到，等它落位再按就是了。
    if (turningRef.current) return;
    suppressClickRef.current = false;
    startRef.current = { x: e.clientX, y: e.clientY, lock: null };
    // 拖动期间轨道不许自己改基准：手指按在图上时量宽一抖，跟手的图就跳一格
    busyRef.current = true;
    setFrozenBase(baseRef.current);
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
    // 固定视野还剩不到一屏就算到头，否则最后半屏会滑出去露出空白
    const atStart = safeIndex <= 0 && dx * swipeSign < 0;
    const atEnd = safeIndex + perView > pages.length - 1 && dx * swipeSign > 0;
    setOffset(atStart || atEnd ? dx * 0.35 : dx);
  };

  const onUp = (e: React.PointerEvent) => {
    const s = startRef.current;
    startRef.current = null;
    if (!s || s.lock !== 'x') {
      setOffset(0);
      setFrozenBase(null);
      busyRef.current = false;
      return;
    }
    suppressClickRef.current = true;
    slideTo(e.clientX - s.x);
  };

  // 轨道 RENDER_CELLS 格：中间那格是当前页，两边各铺 RENDER_SIDE 张。
  // 哪一侧是「下一页」由 nextSide 决定：日漫下一页在左，普通模式下一页在右。
  // 轨道顺序固定是「数组下标递增 = 视觉上从左到右」，所以按 nextSide 决定页码往哪边排。
  offsetRef.current = offset;

  // 当前页的落点：
  //   自然模式——居中，平移量 = 半屏 -（左侧各格宽 + 当前页半宽）
  //   固定视野——贴左（日漫贴右），整屏正好铺满；左侧留白由 origin 那一列自己吃掉
  // 固定视野时屏幕上那几格是 k ∈ [perView, 2*perView)，把第一格的左边缘对准容器左边缘即可
  // 当前屏在轨道上的起始格：普通模式当前页是屏首，日漫当前页是屏尾
  const screenStart = perView > 1 ? (nextSide === 1 ? origin : origin - perView + 1) : origin;
  let before = 0;
  for (let k = 0; k < screenStart; k++) before += (geo.ws[k] || 0) + COMIC_GAP;
  const curW = geo.ws[origin] || 0;
  const base = curW > 0
    ? (perView > 1 ? -before : geo.cw / 2 - (before + curW / 2))
    : geo.cw / 2 - boxWidth() / 2;
  baseRef.current = base;
  // 固定视野的格子宽度：容器等分（减掉格子间距）。DOM 与 JS 用同一个数，
  // 以前 DOM 那边是 width:300% + flex 等分，格子数一改就跟 JS 对不上
  const cellW = geo.cw > 0 ? Math.max(1, (geo.cw - COMIC_GAP * (perView - 1)) / perView) : 0;
  const fixedCellStyle = perView > 1 && cellW > 0
    ? ({ '--comic-cell-w': cellW + 'px', gap: COMIC_GAP + 'px' } as unknown as React.CSSProperties)
    : undefined;

  // 轨道的位移只从这一个地方写，不再放进 style 属性里。
  // 放 style 里的话，React 每次重渲染都会把整条 style 覆盖一遍——
  // 动画进行到一半时被写回起点，眼睛里就是「每次自动翻页都闪一下」。
  // 手划之所以看不出这个问题：按下那一刻 frozenBase 已经等于 base，
  // turn() 里再设同一个值 React 直接 bail out，压根没有重渲染。
  // 自动阅读和方向键是凭空起动画，frozenBase 还是 null，那一次重渲染躲不掉。
  useLayoutEffect(() => {
    const track = trackRef.current;
    if (!track) return;
    // 动画在飞：位置归 rAF 每帧写，这里一动都不能动
    if (animRef.current) return;
    track.style.transform = 'translate3d(' + ((frozenBase === null ? base : frozenBase) + offset) + 'px, 0, 0)';
  }, [base, frozenBase, offset]);

  const cur = pages[safeIndex];
  if (!cur) return null;
  // 视觉第 k 格是当前页往后第几页。固定视野时同一屏里的页也要按顺序排，
  // 所以先把「第几屏」拆成列号，再乘回每屏张数
  const trackPageAt = (k: number) => {
    const off = (k - origin) * nextSide;
    const i = safeIndex + off;
    return i >= 0 && i < pages.length ? i : null;
  };

  return (
    <div
      className={'comic-paged' + (perView > 1 ? ' comic-paged-fixed comic-paged-n' + perView : '')}
      ref={boxRef}
      style={zoom && zoom !== 1 ? ({ '--comic-zoom': zoom } as unknown as React.CSSProperties) : undefined}
      onClick={(e) => {
        if (!suppressClickRef.current) return;
        suppressClickRef.current = false;
        e.preventDefault();
        e.stopPropagation();
      }}
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={onUp}
    >
      {/* 轨道不挂 style.transform：位移由上面那个 useLayoutEffect 命令式写。
          这里也**不能**有 transition，动画是 rAF 一帧一帧推的。 */}
      {/* 固定视野时每格宽度由 style 里的 --comic-cell-w 下发：
          CSS 只负责按这个值排格，宽度只认 ComicView 算出来的这一个数 */}
      <div
        className="comic-track"
        ref={trackRef}
        style={perView > 1 ? fixedCellStyle : undefined}
      >
        {Array.from({ length: cellCount }, (_, k) => {
          const ci = trackPageAt(k);
          const cell = ci === null ? null : pages[ci];
          return (
            // key 用真实页的 key，换页时 React 会复用同一批 img，不会把已下好的图重新挂一遍
            <div className="comic-slide" key={cell ? cell.key : 'blank-' + k} ref={(el) => { slideRefs.current[k] = el; }}>
              {cell ? (
                <ComicPage
                  im={cell.im}
                  label={cell.page + 1}
                  onRetry={() => onRetry?.(cell.chapterId)}
                  // 自然模式限宽用 maxWidth；固定视野的宽度由容器等分算出来，
                  // 再叠一层 maxWidth 会把整屏撑不满、页面之间露出空隙
                  width={perView > 1 ? undefined : (width > 0 && zoom && zoom !== 1 ? Math.round(width * zoom) : width)}
                  onReady={measure}
                  // 轨道上这几格都先下回来，手指一甩就走，不用等它现下
                  eager
                />
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/**
 * 一章漫画：按 comicMode 选排版，页码交给外面显示。
 *
 * pages 是「跨章连读条」——外面把已就绪的几章按顺序拼好传进来，
 * 这里只管把一条连续的内容画出来，翻到章末就自然滑进下一话，不再整章重开。
 */
const ComicView = memo(function ComicView({ pages, mode, view, width, zoom, index, settled, onIndex, onMore, onRetry, bodyRef, advanceRef, preload }: {
  pages: ComicPageItem[];
  mode: ComicMode;
  /** 左右排版的视野：自然 / 双页 / 三页（上下模式忽略） */
  view?: ComicViewMode;
  width: number;
  /** 阅读缩放（Ctrl+滚轮 / ± / 0），漫画跟正文一起缩 */
  zoom?: number;
  index: number;
  /** index 是否真的落在条上（跳章时目标话还在下载就不算，上下模式靠它决定要不要滚） */
  settled?: boolean;
  onIndex: (i: number) => void;
  onMore: (dir: 1 | -1) => void;
  bodyRef?: React.MutableRefObject<HTMLDivElement | null>;
  /** 图片取不回来时，让父级重新拉一次本章正文补密钥 */
  onRetry?: (chapterId: string) => Promise<void> | void;
  /** 自动阅读调它往前推一步，返回 false 表示连读条到头了 */
  advanceRef?: React.MutableRefObject<(() => boolean) | null>;
  /** 左右模式两侧各铺几张，来自设置里的「预载」 */
  preload?: number;
}) {
  if (!pages.length) return <div className="loading">本章没有图片</div>;
  if (mode === 'vertical') {
    return (
      <VerticalStrip
        pages={pages}
        width={width}
        zoom={zoom}
        index={index}
        settled={!!settled}
        onIndex={onIndex}
        bodyRef={bodyRef}
        onRetry={onRetry}
        advanceRef={advanceRef}
      />
    );
  }
  return (
    <PagedComic
      pages={pages}
      width={width}
      zoom={zoom}
      mode={mode}
      view={view}
      index={index}
      onIndex={onIndex}
      onMore={onMore}
      onRetry={onRetry}
      advanceRef={advanceRef}
      preload={preload}
    />
  );
});

export default ComicView;

