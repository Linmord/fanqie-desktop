import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useParams, useNavigate, useSearchParams } from 'react-router-dom';
import { useReader, prefetchChapter } from '@/stores/reader';
import { useBookshelf } from '@/stores/bookshelf';
import { useAccount } from '@/stores/account';
import { useSidebarTabs } from '@/stores/tabs';
import { ConfigProvider, Popover, Slider } from 'antd';
import {
  CaretRightOutlined, CloudDownloadOutlined, CustomerServiceOutlined, FullscreenExitOutlined,
  FullscreenOutlined, InfoCircleOutlined, PauseOutlined, StarFilled, StarOutlined, UnorderedListOutlined,
} from '@ant-design/icons';
import type { Bookmark, Chapter, ComicMode } from '@/types';
import * as api from '@/services/api';
import { hasVisibleFullscreenOverlay, registerPageEscapeController } from '@/services/fullscreenFlow';
import { peekCatalog } from '@/services/catalog';
import { readLocalAudioHistory } from '@/services/audioLocal';
import { registerReaderPageTurn } from '@/services/readerPageTurn';
import CommentDrawer from '@/components/CommentDrawer';
import InlineLoading from '@/components/InlineLoading';
import ProgressBar from '@/components/ProgressBar';
import SettingsPanel from '@/components/Reader/SettingsPanel';
import TocDrawer from '@/components/Reader/TocDrawer';
import OfflineCachePanel from '@/components/Reader/OfflineCachePanel';
import AudioBar from '@/components/Reader/AudioBar';
import DramaJumpButton from '@/components/Reader/DramaJumpButton';
import { fontStackOf, THEMES } from '@/components/Reader/options';
import { useAudio, TITLE_PARA } from '@/stores/audio';
import { useReaderZoom, ZoomHint } from '@/components/Reader/useReaderZoom';
import { readerAntdTheme, readerThemeVars } from '@/components/Reader/readerTheme';
import { useFonts } from '@/stores/fonts';
import { splitParagraphs } from '@/components/Reader/text';
import { BookmarkIcon } from '@/components/Reader/BookmarkIcon';
import SearchBar, { focusSearch } from '@/components/Reader/SearchBar';
import SegmentView, { type CommentPara } from '@/components/Reader/SegmentView';
import PagedView, { type PagedHandle, type PagedTarget } from '@/components/Reader/PagedView';
import ComicView, { canTurnPages, comicSrc, type ComicPageItem } from '@/components/Reader/ComicView';
import { useAutoRead } from '@/components/Reader/useAutoRead';
import { autoReadPauseReasons } from '@/components/Reader/autoReadEngine';
import AutoReadProgressBar from '@/components/Reader/AutoReadProgressBar';
import { useDragScroll } from '@/components/Reader/useDragScroll';
import { useAccelWheel } from '@/components/Reader/velocity';
// 加速度滚动接线：拖动走 useDragScroll 尾速惯性，离散滚轮走 useAccelWheel，共用 velocity.ts 曲线
import { resolveReaderPointerHit } from '@/components/Reader/pointerHit';
import { readerSideZoneAt } from '@/components/Reader/pointerGeometry';
import { nextReaderBackLayer } from '@/components/Reader/backPriority';
import { useTheme } from '@/stores/theme';
import { toastError, toastOk } from '@/utils/toast';

// macOS 隐藏式标题栏的红绿灯压在阅读页左上角，工具栏要让开
const isMac = navigator.userAgent.includes('Mac');

// ?para= 跳过来时给目标段落打的一次性高亮（1.5s 后由 Reader 摘掉）
const PARA_FLASH_CSS = `
.reader-para.para-flash {
  background: var(--accent-soft);
  background: color-mix(in srgb, var(--reader-accent, var(--accent)) 15%, transparent);
  border-radius: 4px;
  transition: background-color 320ms ease;
}
`;

const READER_OVERLAY_SELECTOR = [
  '.ant-popover:not(.ant-popover-hidden)',
  '.ant-dropdown:not(.ant-dropdown-hidden)',
  '.ant-select-dropdown:not(.ant-select-dropdown-hidden)',
  '.ant-drawer-open',
  '.ant-modal-wrap',
].join(',');

function hasVisibleOverlay() {
  return [...document.querySelectorAll(READER_OVERLAY_SELECTOR)].some((el) => {
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || opacityIsZero(style.opacity)) return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  });
}

function opacityIsZero(value: string) {
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) && parsed <= 0.01;
}

const AUDIO_CONTROL_SURFACE = '.audio-bar, .narration-stage, .mini-dock';

function isAudioControlTarget(target: EventTarget | null) {
  const el = target as Element | null;
  return !!el?.closest?.(AUDIO_CONTROL_SURFACE);
}

export default function Reader() {
  const { bookId, chapterId } = useParams<{ bookId: string; chapterId: string }>();
  const nav = useNavigate();
  const bodyRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  // 深链参数：/reader/<bookId>?chapter=<itemId>&para=<paraIndex>
  const [searchParams, setSearchParams] = useSearchParams();
  const listenMode = searchParams.get('listen') === '1';
  const abookParam = (searchParams.get('abook') || '').trim();
  const fontsReady = useFonts((s) => s.ready);
  const appDark = useTheme((s) => s.dark);
  const [commentPara, setCommentPara] = useState<CommentPara | null>(null);
  // 段评抽屉关闭动画期间还要用到章节 id，单独留一份
  const [commentCh, setCommentCh] = useState('');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [tocOpen, setTocOpen] = useState(false);
  // 正文页自选范围缓存（离线入口从详情页挪到这儿）
  const [cacheOpen, setCacheOpen] = useState(false);
  const [cachedIds, setCachedIds] = useState<Set<string>>(new Set());
  // 沉浸模式：往下读时收起工具栏，往上滚或鼠标移到上下边缘时出现
  const [chromeVisible, setChromeVisible] = useState(true);
  // 鼠标停在顶栏/底栏上时暂停自动收起，免得点按钮点一半栏没了
  const [chromeHover, setChromeHover] = useState(false);
  const [audioHold, setAudioHold] = useState(false);
  // 两侧空白区悬停时的上一页/下一页提示
  const [sideHot, setSideHot] = useState<'left' | 'right' | null>(null);
  const [pointerIdle, setPointerIdle] = useState(false);
  const pointerIdleTimerRef = useRef(0);
  const pressOriginRef = useRef<{ x: number; y: number } | null>(null);
  const sideBoundsRef = useRef<{
    left: number;
    right: number;
    bottomLeft: number;
    bottomRight: number;
    bottomEnabled: boolean;
  } | null>(null);
  const [fullScreen, setFullScreen] = useState(false);
  const [progress, setProgress] = useState(0);
  // 拖动进度条时预览的章节序号
  const [preview, setPreview] = useState<number | null>(null);
  const lastTopRef = useRef(0);
  // 翻页模式的页码，用于右下角进度
  const [pageInfo, setPageInfo] = useState({ page: 0, count: 1 });
  const pagedRef = useRef<PagedHandle>(null);
  // 漫画：当前位置（章 + 章内第几张）、自动阅读是否在跑。
  // 位置记「章 + 页」而不是连读条上的一个下标：接章、裁章都会让下标整体平移，
  // 记下标的话平移一发生画面就被甩回最前面，而章 + 页怎么都不会错。
  // page 为 -1 表示「这一章的最后一页」（往上接章时还没取到页数，先这么记）
  const [comicPos, setComicPos] = useState<{ ch: string; page: number }>({ ch: '', page: 0 });
  // 自动阅读开关：漫画和小说共用。小说的两种模式都支持——
  // 滚动模式滚大半屏、翻页模式走一次翻页动画
  const [autoRun, setAutoRun] = useState(false);
  const [contextMenuOpen, setContextMenuOpen] = useState(false);
  const [domOverlayOpen, setDomOverlayOpen] = useState(false);
  const [autoCycleReset, setAutoCycleReset] = useState(0);
  const bumpAutoCycle = useCallback(() => setAutoCycleReset((value) => value + 1), []);
  // 漫画上下模式的滚动容器，自动阅读拿它 scrollBy
  const comicBodyRef = useRef<HTMLDivElement | null>(null);
  // 自动阅读往前推一步：由 ComicView 按当前排版挂上来
  // （上下模式=滚到下一张图，左右模式=走一次翻页动画）。返回 false 表示连读条到头
  const comicAdvanceRef = useRef<(() => boolean) | null>(null);

  const {
    chapters, segments, currentId, settings, loadError,
    loadChapters, openAt, retry, setCurrent, addCommentCount, loadSettings,
    appendNext, prependPrev,
  } = useReader();
  const loggedIn = useAccount((s) => !!s.user);
  const openLogin = useAccount((s) => s.openLogin);
  const bookTitle = useBookshelf((s) => s.items.find((i) => i.book.id === bookId)?.book.title) || '';
  // 缓存面板要封面，书架里没有这本书时退回详情接口拿到的那份
  const shelfBook = useBookshelf((s) => s.items.find((i) => i.book.id === bookId)?.book);
  // 短剧条目误进阅读页时直接回播放器
  useEffect(() => {
    if (shelfBook?.drama && shelfBook.seriesId) nav(`/drama/${shelfBook.seriesId}`, { replace: true });
  }, [shelfBook, nav]);
  const [bookmarks, setBookmarks] = useState<Bookmark[]>([]);
  // 当前位置（章 id:段号），书签按钮据此高亮。字符串相同时 setState 不会重渲染
  const [posKey, setPosKey] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const paged = settings.readingMode === 'page';
  const listening = useAudio((s) => s.open && s.bookId === bookId);
  const audioChapterId = useAudio((s) => (s.open && s.bookId === bookId ? s.chapterId : ''));
  const audioPara = useAudio((s) => (s.open && s.bookId === bookId ? s.para : -1));
  // AI 朗读时双击段落要求高亮立刻跟上，不等音频缓冲/时间轴；真人主播仍按音频时间走。
  const manualAudioPara = useAudio((s) => (s.open && s.bookId === bookId ? s.narrationManualPara : -1));

  // 正文里的 Ant Design 弹层/抽屉/下拉可能由子组件或 portal 打开；统一观察，避免漏掉菜单。
  useEffect(() => {
    let frame = 0;
    const check = () => {
      frame = 0;
      const open = hasVisibleOverlay();
      setDomOverlayOpen((previous) => (previous === open ? previous : open));
    };
    const schedule = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(check);
    };
    check();
    const observer = new MutationObserver(schedule);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['class', 'style', 'aria-hidden'],
    });
    window.addEventListener('resize', schedule);
    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener('resize', schedule);
    };
  }, []);

  // 原生右键菜单没有可靠的关闭回调：打开时暂停，下一次点击/按键/滚动视为已关闭。
  useEffect(() => {
    const root = containerRef.current;
    if (!root) return;
    const onContextMenu = () => setContextMenuOpen(true);
    const close = () => setContextMenuOpen(false);
    root.addEventListener('contextmenu', onContextMenu);
    window.addEventListener('pointerdown', close, true);
    window.addEventListener('keydown', close, true);
    window.addEventListener('wheel', close, { passive: true, capture: true });
    window.addEventListener('blur', close);
    document.addEventListener('visibilitychange', close);
    return () => {
      root.removeEventListener('contextmenu', onContextMenu);
      window.removeEventListener('pointerdown', close, true);
      window.removeEventListener('keydown', close, true);
      window.removeEventListener('wheel', close, true);
      window.removeEventListener('blur', close);
      document.removeEventListener('visibilitychange', close);
    };
  }, []);

  // ---- 漫画 ----
  // 判定：只认详情页给的 comic 结论。
  const [comicInfo, setComicInfo] = useState<{
    bookId: string;
    comic: boolean;
    layout?: 'all' | 'vertical';
    dramaSeriesId?: string;
    title?: string;
    author?: string;
    cover?: string;
  } | null>(null);
  const currentComicInfo = comicInfo?.bookId === bookId ? comicInfo : null;
  const curSeg = segments.find((g) => g.chapter.id === currentId);
  const comicImages = curSeg?.images || [];
  // 只认书目详情里的 comic_book_type 结论。插图章节（轻小说、图解读物）也会
  // 返回 images，不能拿图片当漫画判据，否则正文会被抢走。
  const isComic = !!currentComicInfo?.comic;
  // 长条漫只给上下模式；能左右翻的书三种模式都开着
  const comicPaged = isComic && canTurnPages(comicImages, currentComicInfo?.layout);
  const comicMode: ComicMode = comicPaged ? settings.comicMode : 'vertical';
  const comicWidth = settings.comicWidth;
  const { zoom, hint: zoomHint } = useReaderZoom(isComic ? 'comic' : 'reader');
  const effFontSize = Math.round(settings.fontSize * zoom * 10) / 10;

  // 原生文字选区独立标记，避免与 hover / 当前朗读色混为一体。
  useEffect(() => {
    const root = containerRef.current;
    if (!root) return;
    let raf = 0;

    const clearSelectionMarks = () => {
      root.querySelectorAll<HTMLElement>('[data-reader-selected]').forEach((node) => {
        delete node.dataset.readerSelected;
      });
    };

    const paintSelection = () => {
      raf = 0;
      const nodes = root.querySelectorAll<HTMLElement>('.reader-para, .reader-chapter-title');
      const selection = window.getSelection();
      let range: Range | null = null;
      if (selection?.rangeCount && !selection.isCollapsed) {
        const candidate = selection.getRangeAt(0);
        const start = candidate.startContainer;
        const parent = start.nodeType === Node.ELEMENT_NODE ? start : start.parentNode;
        if (parent && root.contains(parent)) range = candidate;
      }
      nodes.forEach((node) => {
        let selected = false;
        if (range) {
          try {
            selected = range.intersectsNode(node);
          } catch {
            selected = false;
          }
        }
        if (selected) node.dataset.readerSelected = 'true';
        else delete node.dataset.readerSelected;
      });
    };

    const scheduleSelection = () => {
      if (!raf) raf = window.requestAnimationFrame(paintSelection);
    };

    if (isComic) {
      clearSelectionMarks();
      return;
    }
    document.addEventListener('selectionchange', scheduleSelection);
    root.addEventListener('pointerup', scheduleSelection);
    return () => {
      if (raf) window.cancelAnimationFrame(raf);
      document.removeEventListener('selectionchange', scheduleSelection);
      root.removeEventListener('pointerup', scheduleSelection);
    };
  }, [isComic, paged, currentId]);

  // 本话图片的真实加载进度：整话预拉（并发 4），拉完一张算一张。
  // 失败也算完成，否则提示条永远退不掉；正文仍按 ComicView 的懒加载渲染。
  const [comicPrep, setComicPrep] = useState<{ done: number; total: number } | null>(null);
  const comicPrepRef = useRef<HTMLImageElement[]>([]);
  useEffect(() => {
    if (!isComic || !comicImages.length) {
      setComicPrep(null);
      return;
    }
    const srcs = comicImages.map(comicSrc);
    let alive = true;
    let next = 0;
    let active = 0;
    let done = 0;
    comicPrepRef.current = [];
    setComicPrep({ done: 0, total: srcs.length });
    const finish = () => {
      done++;
      if (alive) setComicPrep({ done, total: srcs.length });
    };
    const pump = () => {
      while (alive && active < 4 && next < srcs.length) {
        const src = srcs[next++];
        active++;
        const im = new Image();
        // 失败也算「不再等」，否则提示条永远退不掉
        im.onload = im.onerror = () => { active--; finish(); pump(); };
        im.src = src;
        // 引用不能松手：图还没下完就被 GC 收走，请求会取消
        comicPrepRef.current.push(im);
      }
    };
    pump();
    return () => {
      alive = false;
      comicPrepRef.current = [];
    };
  }, [comicImages, isComic]);

  /**
   * 连读条：把已就绪的几章按顺序拼成一整条。
   *
   * 以前只喂「当前章」的图，滑到章末就得整章换掉，于是画面闪回下一话的第一张。
   * 现在相邻几章在同一条上，翻到章末就是接着滑进下一话，中间不断流。
   * key 带章 id，接章 / 裁章时 React 才不会把已有的图当成新节点重挂。
   */
  const comicPages = useMemo<ComicPageItem[]>(() => {
    const out: ComicPageItem[] = [];
    for (const seg of segments) {
      if (seg.status !== 'ready' || !seg.images.length) continue;
      seg.images.forEach((im, i) => {
        out.push({
          key: seg.chapter.id + ':' + i,
          chapterId: seg.chapter.id,
          chapterTitle: seg.chapter.title,
          page: i,
          total: seg.images.length,
          im,
        });
      });
    }
    return out;
  }, [segments]);

  /**
   * 当前位置在连读条上的下标。
   *
   * 接章、裁章都会让整条长度变化，同样一张图的下标会整体平移，
   * 所以定位只用「章 + 章内第几页」算，页码本身不存下标。
   * 目标章还没进条（正在加载）时停在条上离它最近的一端——绝不能落回 0，
   * 那一下就是把画面甩回最前面。
   */
  const comicIndex = useMemo(() => {
    if (!comicPages.length) return 0;
    const target = comicPos.ch || currentId;
    const first = comicPages.findIndex((p) => p.chapterId === target);
    if (first >= 0) {
      if (comicPos.page < 0) {
        let last = first;
        while (last + 1 < comicPages.length && comicPages[last + 1].chapterId === target) last++;
        return last;
      }
      const at = comicPages.findIndex((p) => p.chapterId === target && p.page === comicPos.page);
      return at >= 0 ? at : first;
    }
    const order = new Map(chapters.map((c, i) => [c.id, i]));
    const ti = order.get(target) ?? 0;
    const hasLater = comicPages.some((p) => (order.get(p.chapterId) ?? 0) > ti);
    return hasLater ? 0 : comicPages.length - 1;
  }, [comicPages, comicPos, currentId, chapters]);

  /**
   * comicIndex 是不是真的指向条上「用户想看的那一页」。
   *
   * 点了下一章、那一话还在下载时它没进条，comicIndex 只能退到条的一端；
   * 上下模式拿到这个信号就不会跟着那个下标乱滚，等目标话进条了再滚过去。
   */
  const comicSettled = useMemo(() => {
    const target = comicPos.ch || currentId;
    if (!target) return false;
    return comicPages.some((p) => p.chapterId === target
      && (comicPos.page < 0 || p.page === comicPos.page));
  }, [comicPages, comicPos, currentId]);

  /** 眼下这一页属于哪一话、第几张——页码提示和进度都读它 */
  const comicCurPage = comicPages[comicIndex];

  // 量出正文/漫画实际占据的横向范围：两侧留白都是上一页/下一页的触发区
  useEffect(() => {
    const measure = () => {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      let left = vw;
      let right = 0;
      let bottomLeft = 0;
      let bottomRight = 0;
      let found = false;
      if (isComic) {
        document.querySelectorAll<HTMLElement>('.comic-img').forEach((img) => {
          const r = img.getBoundingClientRect();
          if (r.width < 20 || r.height < 20) return;
          if (r.right <= 0 || r.left >= vw || r.bottom <= 0 || r.top >= vh) return;
          left = Math.min(left, r.left);
          right = Math.max(right, r.right);
          if (r.left + r.width / 2 < vw / 2) bottomLeft = Math.max(bottomLeft, r.bottom);
          else bottomRight = Math.max(bottomRight, r.bottom);
          found = true;
        });
      } else {
        const view = paged
          ? document.querySelector<HTMLElement>('.reader-page-view')
          : document.querySelector<HTMLElement>('.reader-body .reader-text');
        if (view) {
          const vr = view.getBoundingClientRect();
          const cs = getComputedStyle(view);
          const padL = parseFloat(cs.paddingLeft) || 0;
          const padR = parseFloat(cs.paddingRight) || 0;
          left = vr.left + padL;
          right = vr.right - padR;
          found = right > left;
          if (paged) {
            let lineLeft = vw;
            let lineRight = 0;
            let lb = 0;
            let rb = 0;
            let hasLine = false;
            view.querySelectorAll<HTMLElement>('.reader-para, .reader-chapter-title').forEach((p) => {
              const pr = p.getBoundingClientRect();
              if (pr.bottom <= 0 || pr.top >= vh || pr.right <= 0 || pr.left >= vw) return;
              const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
              let node = walker.nextNode();
              while (node) {
                if (node.nodeValue?.trim()) {
                  const range = document.createRange();
                  range.selectNodeContents(node);
                  for (const rr of Array.from(range.getClientRects())) {
                    if (rr.width <= 2 || rr.height <= 2) continue;
                    if (rr.right <= 0 || rr.left >= vw || rr.bottom <= 0 || rr.top >= vh) continue;
                    lineLeft = Math.min(lineLeft, rr.left);
                    lineRight = Math.max(lineRight, rr.right);
                    if (rr.left + rr.width / 2 < vw / 2) lb = Math.max(lb, rr.bottom);
                    else rb = Math.max(rb, rr.bottom);
                    hasLine = true;
                  }
                }
                node = walker.nextNode();
              }
            });
            if (hasLine) {
              left = lineLeft;
              right = lineRight;
              bottomLeft = lb;
              bottomRight = rb;
            }
          }
        }
      }
      sideBoundsRef.current = found
        ? {
          left,
          right,
          bottomLeft,
          bottomRight,
          bottomEnabled: paged || (isComic && comicMode !== 'vertical'),
        }
        : null;
    };
    measure();
    const timer = window.setTimeout(measure, 180);
    window.addEventListener('resize', measure);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('resize', measure);
    };
  }, [
    isComic, paged, comicMode, currentId, pageInfo.page, comicIndex, comicPages.length,
    settings.fontSize, settings.lineHeight, settings.readerZoom, settings.comicZoom,
    settings.pageWidth, settings.comicMode, segments.length,
  ]);

  useEffect(() => {
    if (!bookId) return;
    let alive = true;
    setComicInfo(null);
    api.bookDetail(bookId).then((d) => {
      if (alive && d) {
        setComicInfo({
          bookId,
          comic: !!d.comic,
          layout: d.comicLayout,
          dramaSeriesId: d.seriesId,
          title: d.title,
          author: d.author,
          cover: d.cover,
        });
      }
    }).catch(() => { /* 取不到就只靠正文里的图片判断 */ });
    return () => { alive = false; };
  }, [bookId]);

  const openSidebarTab = useSidebarTabs((s) => s.openTab);
  const tabTitle = bookTitle || currentComicInfo?.title || '';
  const tabCover = shelfBook?.cover || currentComicInfo?.cover || '';
  const tabComic = currentComicInfo?.comic ?? !!shelfBook?.comic;
  const tabAudio = useAudio((s) => s.open && s.bookId === bookId);
  const tabTone = useAudio((s) => (s.open && s.bookId === bookId ? s.toneKey : ''));
  const tabChapterId = currentId || chapterId;
  useEffect(() => {
    if (!bookId || !tabChapterId || !tabTitle || shelfBook?.drama) return;
    const audioQuery = new URLSearchParams({ listen: '1' });
    if (tabTone.startsWith('abook:')) audioQuery.set('abook', tabTone.slice(6));
    openSidebarTab({
      bookId,
      title: tabTitle,
      cover: tabCover,
      kind: tabAudio ? 'audio' : tabComic ? 'comic' : 'novel',
      href: `/reader/${bookId}/${tabChapterId}${tabAudio ? `?${audioQuery.toString()}` : ''}`,
    });
  }, [bookId, tabChapterId, tabTitle, tabCover, tabComic, tabAudio, tabTone, shelfBook?.drama, openSidebarTab]);

  const updateProgress = useBookshelf((s) => s.updateProgress);
  const savePosition = useBookshelf((s) => s.savePosition);
  const addToShelf = useBookshelf((s) => s.add);
  const removeFromShelf = useBookshelf((s) => s.remove);
  // 只看这本书在不在架，别的书变动不触发重渲染
  const inShelf = useBookshelf((s) => s.items.some((i) => i.book.id === bookId));

  /** 顶栏的收藏按钮：不在架就先取详情再加，在架就移除 */
  const toggleShelf = useCallback(async () => {
    if (!bookId) return;
    try {
      if (inShelf) {
        await removeFromShelf(bookId);
        toastOk('已从书架移除');
        return;
      }
      const detail = await api.bookDetail(bookId);
      if (!detail) {
        toastError('没取到书籍信息，稍后再试');
        return;
      }
      await addToShelf(detail);
      toastOk('已加入书架');
    } catch (err) {
      toastError(err, '操作书架失败');
    }
  }, [bookId, inShelf, addToShelf, removeFromShelf]);

  // 打开阅读页时记下书架上的章内位置。必须在挂载时取：之后换章会把它清零
  const restoreRef = useRef<{ chapterId: string; para: number } | null | undefined>(undefined);
  if (restoreRef.current === undefined) {
    const item = useBookshelf.getState().items.find((i) => i.book.id === bookId);
    restoreRef.current = item?.lastReadParaIndex ? { chapterId: item.lastReadChapterId, para: item.lastReadParaIndex } : null;
  }
  // 章节流重置（或翻页模式换章）后要停的位置：等目标章正文到了再定位
  const pendingRef = useRef<PagedTarget | null>(null);
  // 视口顶部的那一段及其屏幕位置。章节流在上方增删内容、或改字号后，靠它把位置拉回来
  const anchorRef = useRef<{ el: HTMLElement; top: number } | null>(null);
  // 视口顶部是哪章第几段；滚动停下后再写盘
  const posRef = useRef<{ ch: string; para: number } | null>(null);
  const saveTimer = useRef<number>();
  const savePosRef = useRef(() => {});
  savePosRef.current = () => {
    window.clearTimeout(saveTimer.current);
    saveTimer.current = undefined;
    const pos = posRef.current;
    if (bookId && pos) savePosition(bookId, pos.ch, pos.para);
  };

  useEffect(() => {
    loadSettings();
  }, [loadSettings]);

  // 选的是导入字体时读进来注册，好了之后 fontStack 才换上它
  useEffect(() => {
    useFonts.getState().ensure(settings.fontFamily);
  }, [settings.fontFamily]);

  useEffect(() => {
    api.isFullScreen().then(setFullScreen);
    return api.onFullScreenChange(setFullScreen);
  }, []);

  /** 清空章节流，从指定章（的指定段）重新开始 */
  const jump = useCallback((chapter: Chapter, para = 0) => {
    if (saveTimer.current) savePosRef.current();
    pendingRef.current = { chapterId: chapter.id, para };
    anchorRef.current = null;
    openAt(chapter);
  }, [openAt]);

  /**
   * 手动切章时把听书一起带过去。
   * 只有明确「跟随」时才把音频切到目标章；「自动」模式下用户切章只是临时离开，
   * 音频不动，等停手后再自动回到听书位置。否则高亮跟随会把正文拉回旧章，
   * 来回拉扯就会看到翻页动画高频闪烁。
   */
  const syncAudioChapter = useCallback((chapterId: string, audioPara = 0) => {
    if (!settings.followAudio || settings.followAudioAuto) return;
    const audio = useAudio.getState();
    if (!audio.open || audio.bookId !== bookId || audio.chapterId === chapterId) return;
    audio.seekPara(chapterId, audioPara);
  }, [settings.followAudio, settings.followAudioAuto, bookId]);

  // ---- 深链定位：/reader/<bookId>?chapter=<itemId>&para=<paraIndex> ----
  // 只认这一次带进来的参数：进页面时锁存一份，处理完把地址清成规范形态，
  // 之后手动翻章不会被它再拽回去。
  const deepLinkRef = useRef<{ chapterId: string; para: number | null } | null>(null);
  const deepSeenRef = useRef('');
  const deepJumpedRef = useRef('');
  const deepDoneRef = useRef('');
  const flashRef = useRef<{ el: HTMLElement; timer: number } | null>(null);
  const deepKey = `${searchParams.get('chapter') || ''}|${searchParams.get('para') ?? ''}`;
  if (deepKey !== '|' && deepSeenRef.current !== deepKey) {
    const rawPara = searchParams.get('para');
    const n = rawPara === null ? NaN : Number(rawPara);
    deepLinkRef.current = {
      chapterId: searchParams.get('chapter') || '',
      para: Number.isFinite(n) && n >= 0 ? Math.floor(n) : null,
    };
    deepSeenRef.current = deepKey;
  }

  /** 找 ?para= 指向的段落。段落挂的是 data-para（原始行号），顺便兼容 data-para-index */
  const findParaEl = useCallback((chId: string, para: number) => {
    const root = bodyRef.current || containerRef.current;
    if (!root) return null;
    const scope = root.querySelector<HTMLElement>(`[data-seg="${CSS.escape(chId)}"]`) || root;
    return scope.querySelector<HTMLElement>(`[data-para-index="${para}"], [data-para="${para}"]`);
  }, []);

  useEffect(() => {
    const link = deepLinkRef.current;
    if (!bookId || !link) return;
    const key = `${link.chapterId}|${link.para ?? ''}`;
    // 1) 先切到指定章：目录还没到就等，切过一次就不再切
    if (link.chapterId && link.chapterId !== currentId) {
      if (deepJumpedRef.current === key || !chapters.length) return;
      const ch = chapters.find((c) => c.id === link.chapterId);
      if (!ch) return;
      deepJumpedRef.current = key;
      jump(ch, 0);
      syncAudioChapter(ch.id);
      return;
    }
    // 2) 章就位、正文到了再定位段落
    if (link.para === null || isComic || deepDoneRef.current === key) return;
    const seg = segments.find((g) => g.chapter.id === currentId);
    if (!seg || seg.status !== 'ready') return;
    const el = findParaEl(currentId, link.para);
    if (!el) return;
    deepDoneRef.current = key;

    // 翻页模式不能 scrollIntoView（会把分栏的平移推翻），直接翻到那一页
    const pagedView = paged ? pagedRef.current : null;
    pagedView?.revealEl(el);
    requestAnimationFrame(() => {
      if (!pagedView) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      if (flashRef.current) {
        flashRef.current.el.classList.remove('para-flash');
        window.clearTimeout(flashRef.current.timer);
      }
      el.classList.add('para-flash');
      const timer = window.setTimeout(() => {
        el.classList.remove('para-flash');
        if (flashRef.current?.el === el) flashRef.current = null;
      }, 1500);
      flashRef.current = { el, timer };
    });

    // 3) 地址清成规范形态。刚切过章时路径还是旧的，交给上面「读到哪一章地址栏就换成
    //    哪一章」的 effect 重写（它写出来的地址本来就不带 query），两边不抢同一次 replace
    if (chapterId === currentId) {
      const next = new URLSearchParams(searchParams);
      next.delete('para');
      next.delete('chapter');
      setSearchParams(next, { replace: true });
    }
  }, [bookId, chapters, currentId, segments, isComic, paged, chapterId, jump, syncAudioChapter, findParaEl, searchParams, setSearchParams]);

  // ---- 听书跟读：高亮始终跟随；是否把正文滚/翻过去由 settings.followAudio 决定 ----
  const hlElRef = useRef<HTMLElement | null>(null);
  const hlKeyRef = useRef('');
  const audioJumpRef = useRef('');
  const followJumpRef = useRef(false);
  const followJumpTimer = useRef(0);
  const forceRevealRef = useRef(false);
  const suppressListenRevealUntilRef = useRef(0);
  const revealListenFrameRef = useRef(0);
  const pagedAudioTurnRef = useRef<{ timer: number } | null>(null);
  const scrollAudioTurnRef = useRef<{ beforeTop: number; timer: number } | null>(null);
  const manualAudioPageTurnRef = useRef(false);
  const returnAudioRef = useRef(false);
  const returnAudioHandledRef = useRef(false);
  if (searchParams.get('listen') !== '1') returnAudioHandledRef.current = false;
  else if (!returnAudioHandledRef.current) returnAudioRef.current = true;
  const pageTurnBridgeRef = useRef<(dir: 1 | -1) => boolean>(() => false);
  const [wakeTick, setWakeTick] = useState(0);
  const autoListenOnceRef = useRef('');
  const [originCheckedFor, setOriginCheckedFor] = useState('');

  // 「自动」跟随：用户一操作就暂停跟随，停手 5s 或鼠标离开后再回到听书位置
  const [autoHold, setAutoHold] = useState(false);
  const autoHoldRef = useRef(false);
  const autoTimerRef = useRef(0);
  const autoCountdownTimerRef = useRef(0);
  const autoResumeAtRef = useRef(0);
  const [autoCountdown, setAutoCountdown] = useState(0);

  const setAutoHoldBoth = useCallback((v: boolean) => {
    if (autoHoldRef.current === v) return;
    autoHoldRef.current = v;
    setAutoHold(v);
  }, []);

  const clearAutoCountdown = useCallback(() => {
    window.clearInterval(autoCountdownTimerRef.current);
    autoCountdownTimerRef.current = 0;
    autoResumeAtRef.current = 0;
    setAutoCountdown(0);
  }, []);

  const releaseAutoHold = useCallback(() => {
    window.clearTimeout(autoTimerRef.current);
    clearAutoCountdown();
    if (!autoHoldRef.current) return;
    setAutoHoldBoth(false);
    forceRevealRef.current = true;
    setWakeTick((v) => v + 1);
  }, [clearAutoCountdown, setAutoHoldBoth]);

  const markUserBusy = useCallback(() => {
    if (!settings.followAudio || !settings.followAudioAuto) return;
    setAutoHoldBoth(true);
    const resumeAt = Date.now() + 5000;
    autoResumeAtRef.current = resumeAt;
    setAutoCountdown(5);
    window.clearInterval(autoCountdownTimerRef.current);
    autoCountdownTimerRef.current = window.setInterval(() => {
      const left = Math.max(0, Math.ceil((autoResumeAtRef.current - Date.now()) / 1000));
      setAutoCountdown((prev) => (prev === left ? prev : left));
    }, 250);
    window.clearTimeout(autoTimerRef.current);
    autoTimerRef.current = window.setTimeout(() => {
      setAutoHoldBoth(false);
      clearAutoCountdown();
      forceRevealRef.current = true;
      setWakeTick((v) => v + 1);
    }, 5000);
  }, [clearAutoCountdown, settings.followAudio, settings.followAudioAuto, setAutoHoldBoth]);

  useEffect(() => {
    if (!settings.followAudio || !settings.followAudioAuto) {
      window.clearTimeout(autoTimerRef.current);
      clearAutoCountdown();
      setAutoHoldBoth(false);
    }
  }, [clearAutoCountdown, settings.followAudio, settings.followAudioAuto, setAutoHoldBoth]);

  useEffect(() => () => {
    window.clearTimeout(autoTimerRef.current);
    window.clearInterval(autoCountdownTimerRef.current);
  }, []);

  const wakePointer = useCallback(() => {
    window.clearTimeout(pointerIdleTimerRef.current);
    setPointerIdle(false);
    pointerIdleTimerRef.current = window.setTimeout(() => {
      pointerIdleTimerRef.current = 0;
      setPointerIdle(true);
      setSideHot(null);
    }, 3000);
  }, []);

  const showPointer = useCallback(() => {
    window.clearTimeout(pointerIdleTimerRef.current);
    pointerIdleTimerRef.current = 0;
    setPointerIdle(false);
  }, []);

  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState !== 'visible') showPointer();
    };
    window.addEventListener('blur', showPointer);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearTimeout(pointerIdleTimerRef.current);
      pointerIdleTimerRef.current = 0;
      window.removeEventListener('blur', showPointer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [showPointer]);

  /** 听书跨章/跨段跳转期间，暂时别让滚动 track 把 currentId 改回旧章节，否则两边会互相拉扯。 */
  const holdFollowJump = () => {
    followJumpRef.current = true;
    window.clearTimeout(followJumpTimer.current);
    followJumpTimer.current = window.setTimeout(() => {
      followJumpRef.current = false;
    }, 700);
  };

  const clearListenHighlight = () => {
    hlElRef.current?.classList.remove('reader-listening');
    hlElRef.current = null;
    hlKeyRef.current = '';
  };

  const revealListenEl = (el: HTMLElement, instant = false) => {
    if (paged) {
      pagedRef.current?.revealEl(el);
      return;
    }
    const body = bodyRef.current;
    if (!body) return;
    const view = body.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    if (instant) {
      body.scrollTop += r.top - view.top - body.clientHeight * 0.3;
      return;
    }
    if (r.top < view.top + 40 || r.bottom > view.bottom - 80) {
      const top = r.top - view.top - body.clientHeight * 0.3;
      body.scrollBy({ top, behavior: 'smooth' });
    }
  };

  /**
   * 章节刚加载完时，PagedView 会在同一个 layout 提交里先初始化到第 1 页。
   * 高亮翻页必须等它完成这次排版后再执行，否则会被 setPage(0) 覆盖，
   * 看起来像“要到下一段才肯翻页”。
   */
  const scheduleListenReveal = (el: HTMLElement, instant = false) => {
    window.cancelAnimationFrame(revealListenFrameRef.current);
    revealListenFrameRef.current = window.requestAnimationFrame(() => {
      revealListenFrameRef.current = 0;
      if (!el.isConnected || manualAudioPageTurnRef.current) return;
      revealListenEl(el, instant);
    });
  };

  /** 翻页后把听书进度落到新页首段，并立刻把高亮挂到对应段落 */
  const syncAudioToReaderPara = useCallback((chapterId: string, rawPara: number) => {
    const audio = useAudio.getState();
    if (!audio.open || audio.bookId !== bookId) return;
    const seg = useReader.getState().segments.find((g) => g.chapter.id === chapterId);
    const paraIdx = Math.max(0, seg?.paraIdx?.[rawPara] ?? 0);
    suppressListenRevealUntilRef.current = performance.now() + 900;
    audio.seekPara(chapterId, paraIdx);
    const root = containerRef.current;
    const scope = root?.querySelector<HTMLElement>(`[data-seg="${CSS.escape(chapterId)}"]`);
    if (!scope) return;
    let el = scope.querySelector<HTMLElement>(`.reader-para[data-para="${rawPara}"]`);
    if (!el && rawPara === 0) el = scope.querySelector<HTMLElement>('.reader-para');
    if (!el) return;
    root?.querySelectorAll('.reader-listening').forEach((node) => node.classList.remove('reader-listening'));
    el.classList.add('reader-listening');
    hlElRef.current = el;
    hlKeyRef.current = `${chapterId}:${paraIdx}`;
  }, [bookId]);

  const listenElVisible = () => {
    if (!listening || !settings.followAudio || autoHoldRef.current || manualAudioPageTurnRef.current) return false;
    const el = hlElRef.current;
    const body = bodyRef.current;
    if (!el?.isConnected || !body) return false;
    const r = el.getBoundingClientRect();
    const v = body.getBoundingClientRect();
    return r.bottom > v.top && r.top < v.bottom;
  };

  // 自动模式下，用户正在操作（或浮层打开）时先不抢页面；停手后由 wakeTick 追上去
  const autoPaused = settings.followAudioAuto
    && (autoHold || settingsOpen || tocOpen || cacheOpen || commentPara !== null || searchOpen || preview !== null);

  useLayoutEffect(() => {
    if (!listening || !audioChapterId || isComic) {
      forceRevealRef.current = false;
      clearListenHighlight();
      return;
    }
    if (manualAudioPageTurnRef.current) return;
    const seg = segments.find((g) => g.chapter.id === audioChapterId);
    const chapter = chapters.find((c) => c.id === audioChapterId);
    const force = forceRevealRef.current;
    if (!seg) {
      // 章节还没进流里：保留 force，等 segments 到位后补一次 reveal
      if (autoPaused) return;
      if (!settings.followAudio || !chapter || audioJumpRef.current === audioChapterId) return;
      audioJumpRef.current = audioChapterId;
      jump(chapter, 0);
      return;
    }
    audioJumpRef.current = '';
    // 翻页模式一次只排当前章；跟随开着就换到听书所在章
    if (settings.followAudio && paged && audioChapterId !== currentId) {
      if (!autoPaused && chapter && audioJumpRef.current !== audioChapterId) {
        audioJumpRef.current = audioChapterId;
        jump(chapter, 0);
        return;
      }
      if (!autoPaused) return;
    }
    if (settings.followAudio && !autoPaused && !paged && audioChapterId !== currentId) {
      holdFollowJump();
      setCurrent(audioChapterId);
    }

    const trackedPara = manualAudioPara >= 0 ? manualAudioPara : audioPara;
    const raw = trackedPara === TITLE_PARA ? -1 : seg.paraIdx.indexOf(trackedPara);
    const scope = containerRef.current?.querySelector<HTMLElement>(`[data-seg="${CSS.escape(audioChapterId)}"]`);
    const el = trackedPara === TITLE_PARA
      ? scope?.querySelector<HTMLElement>('.reader-chapter-title') || null
      : raw >= 0
        ? scope?.querySelector<HTMLElement>(`.reader-para[data-para="${raw}"]`) || null
        : null;
    if (!el) return;
    const key = `${audioChapterId}:${trackedPara}`;
    const changed = key !== hlKeyRef.current || hlElRef.current !== el;
    if (changed) {
      hlElRef.current?.classList.remove('reader-listening');
      el.classList.add('reader-listening');
      hlElRef.current = el;
      hlKeyRef.current = key;
    }
    forceRevealRef.current = false;
    // 鼠标操作/浮层打开时只暂停自动翻页和滚动，高亮本身始终跟随朗读段
    if (
      settings.followAudio && !autoPaused && (changed || force)
      && performance.now() >= suppressListenRevealUntilRef.current
    ) scheduleListenReveal(el, force);
  }, [
    listening, audioChapterId, audioPara, manualAudioPara, settings.followAudio, segments, chapters,
    currentId, paged, isComic, jump, setCurrent, wakeTick, autoPaused,
  ]);

  // 从迷你播放器点回正文：不是恢复上次阅读位置，而是明确回到正在朗读的那一段。
  // 这一步刻意不受「跟随 / 自动暂停」影响；用户都点“回到正文”了，就该立刻翻到高亮页。
  useEffect(() => {
    if (!returnAudioRef.current || !listening || !audioChapterId || isComic) return;
    const seg = segments.find((g) => g.chapter.id === audioChapterId);
    if (!seg || seg.status !== 'ready' || currentId !== audioChapterId) return;
    const trackedPara = manualAudioPara >= 0 ? manualAudioPara : audioPara;
    const raw = trackedPara === TITLE_PARA ? -1 : seg.paraIdx.indexOf(trackedPara);
    const scope = containerRef.current?.querySelector<HTMLElement>(
      `[data-seg="${CSS.escape(audioChapterId)}"]`,
    );
    const el = trackedPara === TITLE_PARA
      ? scope?.querySelector<HTMLElement>('.reader-chapter-title') || null
      : raw >= 0
        ? scope?.querySelector<HTMLElement>(`.reader-para[data-para="${raw}"]`) || null
        : null;
    if (!el) return;

    const frame = window.requestAnimationFrame(() => {
      revealListenEl(el, true);
      returnAudioRef.current = false;
      returnAudioHandledRef.current = true;
      if (chapterId === currentId) {
        const next = new URLSearchParams(searchParams);
        next.delete('listen');
        setSearchParams(next, { replace: true });
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [
    listening, audioChapterId, audioPara, manualAudioPara, currentId, segments, isComic,
    paged, chapterId, searchParams, setSearchParams,
  ]);

  // 最小化再打开 / 从别的窗口切回来：强制把当前高亮段露出来一次
  useEffect(() => () => window.cancelAnimationFrame(revealListenFrameRef.current), []);

  useEffect(() => {
    if (!listening || !settings.followAudio) return;
    let resizeTimer = 0;
    const wake = () => {
      forceRevealRef.current = true;
      setWakeTick((v) => v + 1);
    };
    const onVisible = () => { if (document.visibilityState === 'visible') wake(); };
    const onResize = () => {
      window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(wake, 180);
    };
    window.addEventListener('focus', wake);
    window.addEventListener('resize', onResize);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearTimeout(resizeTimer);
      window.removeEventListener('focus', wake);
      window.removeEventListener('resize', onResize);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [listening, settings.followAudio]);

  useEffect(() => {
    if (!bookId) return;
    // 目录要等整本书的网页，正文不依赖它：并行先取当前章
    // 首次打开时路由里可能还没有 chapterId（短剧的「本集原著」走 ?chapter=），
    // 深链锁存的章号要一起参与，否则会先跳第一章再被后面的深链覆盖。
    const wantedChapter = chapterId || deepLinkRef.current?.chapterId || '';
    prefetchChapter(wantedChapter, useReader.getState().settings.comicQuality);
    // 地址栏里的章就是我们正在读的章：说明这个地址是下面那个 effect 自己写回去的，
    // 别再重新拉一遍目录、把章节流整个重置——跨章连读会断在这儿
    const now = useReader.getState();
    if (now.bookId === bookId && now.currentId === chapterId) return;

    void (async () => {
      // 阅读页不在主框架里，直接刷新进来时书架还没人load过——
      // 这时候 items 是空的，读不到上次读到哪一页。先补一次。
      if (!useBookshelf.getState().items.length) {
        try { await useBookshelf.getState().load(); } catch { /* 书架拉不到不影响看书 */ }
      }
      // 不在这里清空 restoreRef：StrictMode 下这个 effect 会跑两次，清掉后第二次就丢了位置
      let r = restoreRef.current;
      if (!r) {
        const it = useBookshelf.getState().items.find((i) => i.book.id === bookId);
        if (it && it.lastReadParaIndex) r = { chapterId: it.lastReadChapterId, para: it.lastReadParaIndex };
      }

      await loadChapters(bookId);
      const st = useReader.getState();
      if (st.loadError) return; // 目录本身没拿到，错误卡已由 loadError 渲染
      const ch = st.chapters;
      const target = ch.find((c) => c.id === wantedChapter) || ch[0];
      if (!target) {
        // 目录拿到了却一章都没有：同样别让它停在转圈上
        useReader.setState({ loadError: '这本书没有可读的目录，可能是离线缓存不完整' });
        return;
      }
      const para = r && r.chapterId === target.id ? r.para : 0;
      // 漫画直接用「第几页」当段落号：先把位置钉上，等这一话的图到了自然停在那儿
      if (para > 0) setComicPos({ ch: target.id, page: para });
      jump(target, para);
      // 从详情页/书架点进另一章也算手动切章：听书跟随开着就一起切过去
      syncAudioChapter(target.id);
      // 自动模式：用户主动点进另一章时先让他看，停手后再回到听书位置
      const audio = useAudio.getState();
      if (audio.open && audio.bookId === bookId && audio.chapterId && audio.chapterId !== target.id) {
        markUserBusy();
      }
    })();
  }, [bookId, chapterId, loadChapters, jump, syncAudioChapter, markUserBusy]);

  // 有声版 id 进到 /reader 时，后台解析原小说 id 并原地替换路由（正文已在加载，不阻塞点击）。
  useEffect(() => {
    if (!bookId || !listenMode || abookParam) return;
    let alive = true;
    void api.audioOrigin(bookId).then((origin) => {
      if (!alive) return;
      const nid = origin?.novelId || '';
      if (nid && nid !== bookId) {
        nav(`/reader/${encodeURIComponent(nid)}?listen=1`, { replace: true });
        return;
      }
      setOriginCheckedFor(bookId);
    }).catch(() => {
      if (alive) setOriginCheckedFor(bookId);
    });
    return () => { alive = false; };
  }, [bookId, nav, listenMode, abookParam]);

  // /reader/:bookId?listen=1：从听书榜/听书推荐/书架点进来，直接落到正文并自动起播；
  // 拿到真人主播音色立即弹口播稿（不等音频加载）；AI 书走 TTS 就在正文里听书阅读。
  useEffect(() => {
    if (!bookId || !listenMode) return;
    const savedAudio = readLocalAudioHistory().find((record) => record.book.id === bookId);
    const savedTone = savedAudio?.toneKey
      || (savedAudio?.abookId ? `abook:${savedAudio.abookId}` : '');
    if (!abookParam && !savedAudio && originCheckedFor !== bookId) return;
    if (!currentId || !segments.some((g) => g.chapter.id === currentId)) return;
    const sameAdaptation = !!savedAudio && (
      !abookParam
      || savedAudio.abookId === abookParam
      || savedTone === `abook:${abookParam}`
    );
    const resumeChapterId = sameAdaptation
      && savedAudio?.chapterId
      && segments.some((g) => g.chapter.id === savedAudio.chapterId)
      ? savedAudio.chapterId
      : currentId;
    const resumeEpisode = sameAdaptation ? savedAudio?.episodeId || '' : '';
    const resumeSec = sameAdaptation ? Math.max(0, Number(savedAudio?.positionSec) || 0) : 0;
    const au = useAudio.getState();
    const wantedTone = abookParam ? `abook:${abookParam}` : savedTone;
    if (au.open && au.bookId === bookId && (!wantedTone || au.toneKey === wantedTone)) return;
    const key = `${bookId}:${resumeChapterId}:${abookParam}:${resumeEpisode}`;
    if (autoListenOnceRef.current === key) return;
    autoListenOnceRef.current = key;
    const title = peekCatalog(bookId)?.book?.title || bookTitle || bookId;
    void au.start({
      bookId, bookTitle: title, chapterId: resumeChapterId, para: 0, autoNarration: true,
      ...(wantedTone ? { toneKey: wantedTone } : {}),
      ...(resumeEpisode ? { episodeId: resumeEpisode } : {}),
      ...(resumeSec > 0 ? { resumeSec } : {}),
    });
  }, [bookId, bookTitle, currentId, segments, listenMode, abookParam, originCheckedFor]);

  // 切换滚动 / 翻页：按当前读到的段落重新打开。必须在渲染时就记下位置——
  // 新模式的视图先挂载，会把 posRef 改写成它的第一页 / 视口顶部。
  // 还没定位过（刚打开、设置刚读到）就交给新模式去消费待恢复的位置
  const modeRef = useRef(settings.readingMode);
  const switchRef = useRef<PagedTarget | null>(null);
  if (modeRef.current !== settings.readingMode) {
    modeRef.current = settings.readingMode;
    const pos = posRef.current;
    if (!pendingRef.current && pos) {
      switchRef.current = { chapterId: pos.ch, para: pos.para };
      // 翻页视图直接消费它；滚动视图要重置章节流，在下面的 effect 里跳
      pendingRef.current = switchRef.current;
    }
  }
  useEffect(() => {
    setChromeVisible(!paged);
    const t = switchRef.current;
    switchRef.current = null;
    if (!t || paged) return;
    const ch = useReader.getState().chapters.find((c) => c.id === t.chapterId);
    if (ch) jump(ch, t.para);
  }, [paged, jump]);

  // 翻页模式只渲染当前章，但前后章都要先加载好，翻过章首章末时没有等待
  useEffect(() => {
    if (!paged) return;
    const s = useReader.getState();
    const i = s.segments.findIndex((g) => g.chapter.id === s.currentId);
    if (i < 0) return;
    if (i === s.segments.length - 1) s.appendNext();
    if (i === 0) useReader.getState().prependPrev();
  }, [paged, segments, currentId]);

  useEffect(() => {
    if (bookId) api.getBookmarks(bookId).then(setBookmarks);
  }, [bookId]);

  // 每章有书签的段号，给正文画标记；没变的章沿用同一个 Set，段落不必重渲染
  const marks = useMemo(() => {
    const m = new Map<string, Set<number>>();
    bookmarks.forEach((b) => (m.get(b.chapterId) || m.set(b.chapterId, new Set()).get(b.chapterId)!).add(b.para));
    return m;
  }, [bookmarks]);
  const marked = bookmarks.some((b) => `${b.chapterId}:${b.para}` === posKey);

  /** 当前位置有书签就删掉，没有就加上 */
  const toggleBookmark = () => {
    const pos = posRef.current;
    if (!bookId || !pos) return;
    const { chapters: list, segments: segs } = useReader.getState();
    let next: Bookmark[];
    if (bookmarks.some((b) => b.chapterId === pos.ch && b.para === pos.para)) {
      next = bookmarks.filter((b) => !(b.chapterId === pos.ch && b.para === pos.para));
    } else {
      const seg = segs.find((g) => g.chapter.id === pos.ch);
      const text = seg ? splitParagraphs(seg.content).find((p) => p.line >= pos.para)?.text || '' : '';
      const order = (id: string) => list.findIndex((c) => c.id === id);
      next = [...bookmarks, {
        chapterId: pos.ch,
        chapterTitle: list.find((c) => c.id === pos.ch)?.title || '',
        para: pos.para,
        excerpt: text.slice(0, 40),
        createdAt: Date.now(),
      }].sort((a, b) => order(a.chapterId) - order(b.chapterId) || a.para - b.para);
    }
    setBookmarks(next);
    api.saveBookmarks(bookId, next);
  };

  const removeBookmark = (bm: Bookmark) => {
    if (!bookId) return;
    const next = bookmarks.filter((b) => b !== bm);
    setBookmarks(next);
    api.saveBookmarks(bookId, next);
  };

  // 读到哪一章，地址栏就换成哪一章：刷新 / 重开窗口还能落回这一章
  // （章内位置另由书架进度兜；这里只管「哪一章」，所以用 replace 不写历史记录）
  useEffect(() => {
    if (!bookId || !currentId || chapterId === currentId) return;
    nav('/reader/' + bookId + '/' + currentId, { replace: true });
  }, [bookId, currentId, chapterId, nav]);

  // 当前章变了就更新书架进度（会同步云端）
  useEffect(() => {
    if (!bookId || !currentId) return;
    const list = useReader.getState().chapters;
    const i = list.findIndex((c) => c.id === currentId);
    if (i >= 0) updateProgress(bookId, list[i].id, list[i].title, i, list.length);
  }, [currentId, bookId, updateProgress]);

  // 登录后自动重试加载失败的章节
  useEffect(() => {
    if (!loggedIn) return;
    useReader.getState().segments.filter((g) => g.status === 'error').forEach((g) => retry(g.chapter.id));
  }, [loggedIn, retry]);

  // 离开阅读页时把还没写盘的位置存下来，并清空章节流
  useEffect(() => () => {
    if (saveTimer.current) savePosRef.current();
    window.clearTimeout(followJumpTimer.current);
    if (pagedAudioTurnRef.current) window.clearTimeout(pagedAudioTurnRef.current.timer);
    if (scrollAudioTurnRef.current) window.clearTimeout(scrollAudioTurnRef.current.timer);
    manualAudioPageTurnRef.current = false;
    useReader.getState().reset();
  }, []);

  /** 找视口顶部的那一段（二分，段落按文档顺序排列） */
  const topAnchor = useCallback(() => {
    const body = bodyRef.current;
    if (!body) return null;
    const list = body.querySelectorAll<HTMLElement>('.reader-anchor');
    if (!list.length) return null;
    const top = body.getBoundingClientRect().top + 1;
    let lo = 0;
    let hi = list.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (list[mid].getBoundingClientRect().bottom <= top) lo = mid + 1;
      else hi = mid;
    }
    return list[lo];
  }, []);

  const armPagedAudioTurn = useCallback(() => {
    if (pagedAudioTurnRef.current) window.clearTimeout(pagedAudioTurnRef.current.timer);
    const pending = { timer: 0 };
    pending.timer = window.setTimeout(() => {
      if (pagedAudioTurnRef.current === pending) pagedAudioTurnRef.current = null;
    }, 800);
    pagedAudioTurnRef.current = pending;
  }, []);

  const consumePagedAudioTurn = useCallback(() => {
    const pending = pagedAudioTurnRef.current;
    if (!pending) return false;
    window.clearTimeout(pending.timer);
    pagedAudioTurnRef.current = null;
    return true;
  }, []);

  const finishScrollAudioTurn = useCallback(() => {
    const pending = scrollAudioTurnRef.current;
    if (!pending) return;
    window.clearTimeout(pending.timer);
    scrollAudioTurnRef.current = null;
    manualAudioPageTurnRef.current = false;
    const body = bodyRef.current;
    if (!body || Math.abs(body.scrollTop - pending.beforeTop) <= 2) return;
    const anchor = topAnchor();
    const chapterId = anchor?.dataset.ch;
    if (!anchor || !chapterId) return;
    syncAudioToReaderPara(chapterId, Number(anchor.dataset.para) || 0);
  }, [syncAudioToReaderPara, topAnchor]);

  const beginScrollAudioTurn = useCallback(() => {
    const body = bodyRef.current;
    if (!body) return;
    if (scrollAudioTurnRef.current) window.clearTimeout(scrollAudioTurnRef.current.timer);
    manualAudioPageTurnRef.current = true;
    scrollAudioTurnRef.current = {
      beforeTop: body.scrollTop,
      timer: window.setTimeout(finishScrollAudioTurn, 900),
    };
  }, [finishScrollAudioTurn]);

  /** 记下锚点、当前章、章内进度 */
  const track = () => {
    const body = bodyRef.current;
    const a = topAnchor();
    if (!body || !a) return;
    anchorRef.current = { el: a, top: a.getBoundingClientRect().top };
    const ch = a.dataset.ch!;
    posRef.current = { ch, para: Number(a.dataset.para) || 0 };
    setPosKey(`${ch}:${posRef.current.para}`);
    // 听书高亮就在眼前时，顶部那一行可能还是上一章的尾巴；这时别把当前章切走，
    // 否则进度条/地址栏会跟听书章节来回跳。
    const keepAudio = ch !== audioChapterId && listenElVisible();
    if (!followJumpRef.current && !keepAudio) setCurrent(ch);
    const seg = body.querySelector<HTMLElement>(`[data-seg="${CSS.escape(ch)}"]`);
    if (seg) {
      const passed = body.getBoundingClientRect().top - seg.getBoundingClientRect().top;
      const span = seg.offsetHeight - body.clientHeight;
      setProgress(span > 0 ? Math.min(1, Math.max(0, passed / span)) : 1);
    }
  };

  /** 离两头不到 1.5 屏时接上前后章 */
  const grow = () => {
    const body = bodyRef.current;
    if (!body) return;
    const s = useReader.getState();
    const screen = body.clientHeight * 1.5;
    if (body.scrollHeight - body.scrollTop - body.clientHeight < screen) s.appendNext();
    if (body.scrollTop < screen) s.prependPrev();
  };

  // 章节流或排版变化后：先把阅读位置拉回原处，再看要不要接新章节
  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    const pending = pendingRef.current;
    if (pending) {
      const first = useReader.getState().segments[0];
      if (!first || first.chapter.id !== pending.chapterId) return;
      if (first.status === 'loading') {
        body.scrollTop = 0;
        lastTopRef.current = 0;
        return;
      }
      pendingRef.current = null;
      // 记下的那一行可能已被清洗掉（空行），取它之后的第一段
      const el = pending.para > 0
        ? [...body.querySelectorAll<HTMLElement>(`[data-seg="${CSS.escape(first.chapter.id)}"] .reader-para`)]
          .find((p) => Number(p.dataset.para) >= pending.para) || null
        : null;
      body.scrollTop = el ? body.scrollTop + el.getBoundingClientRect().top - body.getBoundingClientRect().top : 0;
      if (!el) setChromeVisible(true);
    } else {
      const a = anchorRef.current;
      if (a?.el.isConnected) {
        const d = a.el.getBoundingClientRect().top - a.top;
        if (Math.abs(d) > 0.5) body.scrollTop += d;
      }
    }
    lastTopRef.current = body.scrollTop;
    track();
    grow();
    // 版面重排（补章、改字号、缩放）后，锚点恢复可能把听书高亮顶出视野；跟随时再钉回去。
    if (listening && settings.followAudio && hlElRef.current?.isConnected) {
      scheduleListenReveal(hlElRef.current, true);
    }
  }, [segments, effFontSize, settings.lineHeight, settings.pageWidth, settings.fontFamily, fontsReady, settings.paraSpacing, settings.indent, listening, settings.followAudio]); // eslint-disable-line react-hooks/exhaustive-deps

  const onScroll = () => {
    const body = bodyRef.current;
    if (!body || pendingRef.current) return;
    const st = body.scrollTop;
    const delta = st - lastTopRef.current;
    lastTopRef.current = st;
    // 一开始滚动就收起工具栏；要看进度条和目录，双击页面唤出
    if (Math.abs(delta) > 2) setChromeVisible(false);
    track();
    grow();
    if (scrollAudioTurnRef.current) {
      const pending = scrollAudioTurnRef.current;
      window.clearTimeout(pending.timer);
      pending.timer = window.setTimeout(finishScrollAudioTurn, 160);
    }

    window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => savePosRef.current(), 600);
  };

  /** 翻页模式换章：已加载就直接切过去，否则重置章节流。往回翻进上一章时停在它的最后一页 */
  const turnChapter = (delta: number, toLast = false) => {
    const { chapters: list, currentId: cur, segments: segs } = useReader.getState();
    const target = list[list.findIndex((c) => c.id === cur) + delta];
    if (!target) return;
    const goal: PagedTarget = { chapterId: target.id, para: 0, ...(toLast && { edge: 'last' as const }) };
    if (segs.some((g) => g.chapter.id === target.id)) {
      pendingRef.current = goal;
      setCurrent(target.id);
    } else {
      jump(target);
      pendingRef.current = goal;
    }
    if (consumePagedAudioTurn()) syncAudioToReaderPara(target.id, 0);
    else syncAudioChapter(target.id);
  };

  /** 漫画读到哪一话第几页也记下来：刷新、重开都要落回这一页 */
  useEffect(() => {
    if (!isComic || !comicCurPage) return;
    posRef.current = { ch: comicCurPage.chapterId, para: comicCurPage.page };
    window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => savePosRef.current(), 600);
  }, [isComic, comicCurPage]);

  /** 翻页模式下记下当前页开头的段落，翻停后再写盘 */
  const onPagedPosition = useCallback((ch: string, para: number) => {
    if (consumePagedAudioTurn()) syncAudioToReaderPara(ch, para);
    posRef.current = { ch, para };
    setPosKey(`${ch}:${para}`);
    window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => savePosRef.current(), 600);
  }, [consumePagedAudioTurn, syncAudioToReaderPara]);

  /** 跳到前后章的章首：已经在流里就直接滚过去，否则重置章节流 */
  const goChapter = (delta: number) => {
    const { chapters: list, currentId: cur, segments: segs } = useReader.getState();
    const target = list[list.findIndex((c) => c.id === cur) + delta];
    // 漫画必须排在 paged 前面判：readingMode 是小说那边「滚动 / 翻页」的设置，
    // 漫画根本没有 .reader-seg，可 paged 照样是 true。以前这一行在前面，
    // 于是漫画点前后章会走进小说的 turnChapter——它只改 currentId、不动 comicPos，
    // 「当前页不属于当前章就 setCurrent」又立刻把 currentId 掰回来，地址栏就来回跳。
    if (isComic) {
      if (!target) return;
      const ready = segs.some((g) => g.chapter.id === target.id && g.status === 'ready');
      // 已经在章节流里（哪怕还在下载）：原地等它就绪，别去动整条
      const inFlow = segs.some((g) => g.chapter.id === target.id);
      // 等目标章进条期间，连读条报上来的下标一律不采信，
      // 否则它报的是「条上最靠边的那张」，会把位置改回旧章
      if (!ready) markPending(target.id);
      // comicPos 挪到目标章开头，让连读条自己接过去
      setComicPos({ ch: target.id, page: 0 });
      // 只有这一章根本不在流里才重置；openAt 会清成只剩一个 loading 段，
      // 那一瞬间整条没有图，画面会白一下，所以能不用就不用
      if (!inFlow) jump(target);
      return;
    }
    if (paged) return turnChapter(delta);
    const body = bodyRef.current;
    if (!body || !target) return;
    const el = segs.some((g) => g.chapter.id === target.id && g.status === 'ready')
      ? body.querySelector<HTMLElement>(`[data-seg="${CSS.escape(target.id)}"]`)
      : null;
    if (el) body.scrollTop += el.getBoundingClientRect().top - body.getBoundingClientRect().top;
    else jump(target);
    syncAudioChapter(target.id);
  };

  const cycleReaderTheme = () => {
    const index = THEMES.findIndex((item) => item.value === settings.theme);
    const next = THEMES[(index + 1) % THEMES.length];
    void useReader.getState().updateSettings({ theme: next.value });
  };

  const stepVerticalComic = (dir: 1 | -1) => {
    const box = comicBodyRef.current;
    if (!box) return;
    const blocks = [...box.querySelectorAll<HTMLElement>('.comic-page-block')];
    if (!blocks.length) return;
    const target = blocks[Math.max(0, Math.min(blocks.length - 1, comicIndex + dir))];
    if (!target) return;
    const top = box.getBoundingClientRect().top;
    box.scrollTo({
      top: box.scrollTop + target.getBoundingClientRect().top - top,
      behavior: 'smooth',
    });
  };

  const stepReaderPage = (dir: 1 | -1) => {
    if (isComic) {
      if (comicMode === 'vertical') stepVerticalComic(dir);
      else {
        const forwardKey = comicMode === 'manga' ? 'ArrowLeft' : 'ArrowRight';
        const backwardKey = comicMode === 'manga' ? 'ArrowRight' : 'ArrowLeft';
        window.dispatchEvent(new KeyboardEvent('keydown', { key: dir > 0 ? forwardKey : backwardKey }));
      }
      return;
    }
    if (paged) {
      if (dir > 0) pagedRef.current?.next();
      else pagedRef.current?.prev();
      return;
    }
    const body = bodyRef.current;
    if (!body) return;
    const overlap = effFontSize * settings.lineHeight * 2;
    body.scrollBy({ top: dir * (body.clientHeight - overlap), behavior: 'smooth' });
  };

  const turnListeningPage = (dir: 1 | -1): boolean => {
    const audio = useAudio.getState();
    if (!audio.open || audio.bookId !== bookId || isComic) return false;
    if (paged) armPagedAudioTurn();
    else beginScrollAudioTurn();
    stepReaderPage(dir);
    return true;
  };

  pageTurnBridgeRef.current = turnListeningPage;

  useEffect(() => {
    if (!bookId || isComic) return;
    return registerReaderPageTurn(bookId, (dir) => pageTurnBridgeRef.current(dir));
  }, [bookId, isComic]);

  /** 听书时上下键：切到上一段/下一段，并让高亮立刻跟上 */
  const stepAudioPara = (dir: 1 | -1) => {
    const audio = useAudio.getState();
    const root = containerRef.current;
    if (!root || !audio.open || audio.bookId !== bookId || !audio.chapterId) return;
    const seg = useReader.getState().segments.find((g) => g.chapter.id === audio.chapterId);
    const scope = root.querySelector<HTMLElement>(`[data-seg="${CSS.escape(audio.chapterId)}"]`);
    if (!seg || !scope) return;
    const items: { el: HTMLElement; idx: number }[] = [];
    scope.querySelectorAll<HTMLElement>('.reader-para').forEach((el) => {
      const raw = Number(el.dataset.para) || 0;
      const idx = Math.max(0, seg.paraIdx?.[raw] ?? 0);
      if (!items.length || items[items.length - 1].idx !== idx) items.push({ el, idx });
    });
    if (!items.length) return;
    const current = audio.narrationManualPara >= 0 ? audio.narrationManualPara : audio.para;
    let pos = items.findIndex((item) => item.idx === current);
    if (pos < 0) pos = items.findIndex((item) => item.idx > current);
    if (pos < 0) pos = dir > 0 ? items.length - 1 : 0;
    const target = items[Math.max(0, Math.min(items.length - 1, pos + dir))];
    if (!target) return;
    const wasPlaying = audio.playing;
    audio.pause();
    audio.seekPara(audio.chapterId, target.idx);
    const after = useAudio.getState();
    const effective = after.narrationManualPara >= 0 ? after.narrationManualPara : after.para;
    if (effective === target.idx) {
      root.querySelectorAll('.reader-listening').forEach((el) => el.classList.remove('reader-listening'));
      target.el.classList.add('reader-listening');
      hlElRef.current = target.el;
      forceRevealRef.current = true;
      if (settings.followAudio) revealListenEl(target.el, true);
    }
    if (wasPlaying) {
      window.setTimeout(() => {
        const cur = useAudio.getState();
        if (!cur.open || cur.bookId !== bookId || cur.error) return;
        if (!cur.playing && !cur.loading) cur.resume();
      }, effective === target.idx ? 90 : 30);
    }
  };

  /** 两侧热区绕开正文段落：文字优先给双击听书/选区，留白与滚动条边缘才触发翻页。 */
  const detectSideAt = useCallback((x: number, y: number): 'left' | 'right' | null => {
    const root = containerRef.current;
    const bounds = sideBoundsRef.current;
    if (!root || !bounds) return null;
    const target = document.elementFromPoint(x, y) as HTMLElement | null;
    const inRoot = !!target && root.contains(target);
    if (target && !inRoot) {
      // 系统滚动条有时把命中目标报成 html/body；真正的弹层/抽屉仍在 root 外，必须拦截。
      const viewportChrome = target === document.documentElement || target === document.body;
      if (!viewportChrome) return null;
    }
    if (inRoot && target.closest('button,a,input,textarea,select,label,[role="button"],[role="slider"],.ant-slider,.ant-select,.ant-popover,.ant-dropdown,.ant-drawer,.ant-modal,.ant-tooltip,.reader-header,.reader-nav,.audio-bar,.reader-fab-group,.reader-search,.reader-hotzone,.reader-hotzones,.narration-stage,.para-comment,.mini-player')) return null;
    if (inRoot && target.closest('.reader-para,.reader-chapter-title')) return null;
    const vw = window.innerWidth;
    const zoneSide = readerSideZoneAt(x, vw);
    if (zoneSide) return zoneSide;
    if (!inRoot) return null;
    if (!target.closest('.reader-paged,.reader-page-view,.reader-body,.reader-text,.reader-seg,.comic-strip,.comic-paged,.comic-view,.comic-page-block,.comic-img')) return null;
    const inMargin = x < bounds.left - 2 || x > bounds.right + 2;
    const halfBottom = x < vw / 2 ? bounds.bottomLeft : bounds.bottomRight;
    const inBottom = bounds.bottomEnabled && halfBottom > 0 && y > halfBottom + 6;
    if (!inMargin && !inBottom) return null;
    return x < vw / 2 ? 'left' : 'right';
  }, []);

  const closeChromeForAuto = () => {
    if (!autoRun) return;
    setChromeVisible(false);
    setChromeHover(false);
  };

  const closeReaderOverlay = (): boolean => {
    const layer = nextReaderBackLayer({
      comment: commentPara !== null,
      toc: tocOpen,
      settings: settingsOpen,
      cache: cacheOpen,
      search: searchOpen,
    });
    if (!layer) return false;
    if (layer === 'comment') setCommentPara(null);
    else if (layer === 'toc') setTocOpen(false);
    else if (layer === 'settings') setSettingsOpen(false);
    else if (layer === 'cache') setCacheOpen(false);
    else setSearchOpen(false);
    closeChromeForAuto();
    return true;
  };

  const handleReaderBack = () => {
    if (closeReaderOverlay()) return;
    nav(-1);
  };

  // 页面级 Esc 协调：交给 App 统一调度，避免 App 的 Esc 与阅读器同时退全屏/返回。
  const readerEscapeRef = useRef<() => boolean>(() => false);
  readerEscapeRef.current = () => {
    if (document.querySelector('.narration-stage')) return false;
    if (closeReaderOverlay()) return true;
    if (hasVisibleFullscreenOverlay(document)) return false;
    if (fullScreen || document.fullscreenElement) {
      void api.setFullScreen(false).catch(() => undefined);
      return true;
    }
    nav(-1);
    return true;
  };
  useEffect(() => registerPageEscapeController({
    handleEscape: () => readerEscapeRef.current(),
    isLocalFullscreen: () => false,
    exitAllFullscreen: () => {
      void api.setFullScreen(false).catch(() => undefined);
    },
  }), []);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      markUserBusy();
      if (document.querySelector('.narration-stage')) return;
      if ((e.metaKey || e.ctrlKey) && !e.altKey && (e.key === 'f' || e.key === 'F') && !commentPara && !tocOpen) {
        e.preventDefault();
        if (searchOpen) focusSearch();
        else setSearchOpen(true);
        return;
      }
      if (e.key === 'Escape' && !e.metaKey && !e.ctrlKey && !e.altKey) {
        // Esc 由 App 的分层协调器统一调用 readerEscapeRef 处理（浮层 → 全屏 → 返回），这里不再重复执行
        return;
      }
      // 段评、目录抽屉打开时，按键留给抽屉；带修饰键的组合留给系统；输入框里打字不触发快捷键
      if (commentPara || tocOpen || e.metaKey || e.ctrlKey || e.altKey) return;
      if ((e.target as HTMLElement).closest?.('input, textarea')) return;
      if (e.key === 'Tab') {
        if (settingsOpen || searchOpen || cacheOpen) return;
        e.preventDefault();
        if (chromeVisible) {
          setChromeVisible(false);
          setChromeHover(false);
        } else {
          setChromeVisible(true);
        }
        return;
      }
      if (e.key === 'b' || e.key === 'B') {
        toggleBookmark();
        return;
      }
      if (e.key === 't' || e.key === 'T') {
        setSettingsOpen(false);
        setTocOpen(true);
        return;
      }
      // 听书时：上下切上一段/下一段；左右翻页，并让听书进度跟到新页首段
      const audioNow = useAudio.getState();
      if (!isComic && audioNow.open && audioNow.bookId === bookId) {
        if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
          e.preventDefault();
          stepAudioPara(e.key === 'ArrowDown' ? 1 : -1);
          return;
        }
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          e.preventDefault();
          turnListeningPage(e.key === 'ArrowRight' ? 1 : -1);
          return;
        }
      }
      if (autoRun && ['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'PageDown', 'PageUp', ' '].includes(e.key)) {
        bumpAutoCycle();
      }
      const pageDir = e.key === 'ArrowLeft' || e.key === 'ArrowUp' || e.key === 'PageUp'
        ? -1
        : e.key === 'ArrowRight' || e.key === 'ArrowDown' || e.key === 'PageDown'
          ? 1
          : 0;
      if (isComic) {
        if (comicMode === 'vertical' && pageDir) {
          e.preventDefault();
          stepReaderPage(pageDir);
        }
        return;
      }
      // 翻页模式：左右、上下、空格、PageUp/PageDown 都是翻页
      if (paged) {
        const flip = (dir: 1 | -1) => {
          e.preventDefault();
          if (dir > 0) pagedRef.current?.next();
          else pagedRef.current?.prev();
        };
        switch (e.key) {
          case 'ArrowRight':
          case 'ArrowDown':
          case 'PageDown': return flip(1);
          case 'ArrowLeft':
          case 'ArrowUp':
          case 'PageUp': return flip(-1);
          case ' ': return flip(e.shiftKey ? -1 : 1);
        }
        return;
      }
      const body = bodyRef.current;
      if (!body) return;
      // 翻一屏时留出约两行重叠，方便接上文
      const overlap = effFontSize * settings.lineHeight * 2;
      const scroll = (top: number) => {
        e.preventDefault();
        body.scrollBy({ top, behavior: 'smooth' });
      };
      switch (e.key) {
        case 'ArrowDown':
        case 'ArrowRight': return scroll(body.clientHeight - overlap);
        case 'ArrowUp':
        case 'ArrowLeft': return scroll(-(body.clientHeight - overlap));
        case 'PageUp': return scroll(-(body.clientHeight - overlap));
        case 'PageDown':
        case ' ':
          return scroll((e.key === ' ' && e.shiftKey ? -1 : 1) * (body.clientHeight - overlap));
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }); // 每次渲染重新绑定，拿到最新的状态

  /** 从视口顶部那一段开始听；段落序号换成段评同款 idx，和音频时间轴对得上 */
  const startListen = () => {
    const pos = posRef.current;
    if (!pos || !bookId) return;
    const seg = useReader.getState().segments.find((g) => g.chapter.id === pos.ch);
    void useAudio.getState().start({
      bookId,
      bookTitle,
      chapterId: pos.ch,
      para: Math.max(0, seg?.paraIdx[pos.para] ?? 0),
    });
  };

  /** Ctrl/⌘ + 双击某段：从该段开始听；已经在听就跳到该段。para 是原始行号。 */
  const startListenFrom = useCallback((chapterId: string, para: number) => {
    if (!bookId) return;
    const seg = useReader.getState().segments.find((g) => g.chapter.id === chapterId);
    const idx = Math.max(0, seg?.paraIdx[para] ?? 0);
    const audio = useAudio.getState();
    // 已在听另一本书时双击段落：切换到这本书并从该段开始
    if (audio.open && audio.bookId !== bookId) {
      void audio.start({ bookId, bookTitle, chapterId, para: idx, manualHighlight: true });
      return;
    }
    if (audio.open && audio.bookId === bookId) {
      audio.seekPara(chapterId, idx);
    } else {
      void audio.start({ bookId, bookTitle, chapterId, para: idx, manualHighlight: true });
    }
  }, [bookId, bookTitle]);

  const onComment = useCallback((p: CommentPara) => {
    setCommentCh(p.chapterId);
    setCommentPara(p);
  }, []);

  /**
   * 连读条到头了：把下一话接上，并且直接把位置钉到它的第一张。
   *
   * 老做法是 jump(下一章)——那是整章重开：先清空所有已加载的章，
   * 画面闪回下一话的第一张再重新加载，看起来就像"跳回开头"。
   * 现在只是往条尾追加一章，位置照旧往前走一格。
   */
  const comicAppend = useCallback(() => {
    const { segments: segs, chapters: list } = useReader.getState();
    const last = segs[segs.length - 1];
    const next = last ? list[list.findIndex((c) => c.id === last.chapter.id) + 1] : undefined;
    // 目录里真没有下一话了：停在这儿，别让定时器空转
    if (!next) { setAutoRun(false); return false; }
    // 新章还没进条，先挂等待：这段时间里的 onIndex 都是旧条上的下标
    markPending(next.id);
    setComicPos({ ch: next.id, page: 0 });
    appendNext();
    return true;
  }, [appendNext]);

  /** 往上翻到条首了：把上一话接到条头，位置落到它的最后一页 */
  const comicPrepend = useCallback(() => {
    const { segments: segs, chapters: list } = useReader.getState();
    const first = segs[0];
    const prev = first ? list[list.findIndex((c) => c.id === first.chapter.id) - 1] : undefined;
    if (!prev) return false;
    // 页数这会儿还不知道（章还没取回来），记 -1 表示"最后一页"
    markPending(prev.id);
    setComicPos({ ch: prev.id, page: -1 });
    prependPrev();
    return true;
  }, [prependPrev]);

  const chromeOpen = chromeVisible || chromeHover;
  const showChrome = chromeOpen || audioHold || settingsOpen || tocOpen || cacheOpen || preview !== null;
  const pauseReasons = autoReadPauseReasons({
    chrome: chromeOpen,
    settings: settingsOpen,
    toc: tocOpen,
    cache: cacheOpen,
    comment: commentPara !== null,
    search: searchOpen,
    chapterPreview: preview !== null,
    audioMenu: audioHold,
    contextMenu: contextMenuOpen,
    domOverlay: domOverlayOpen,
  });
  const autoSuspended = pauseReasons.length > 0;
  const readerLayerOpen = commentPara !== null || settingsOpen || tocOpen || cacheOpen || searchOpen;
  const readerOverlayOpen = readerLayerOpen || audioHold || domOverlayOpen || contextMenuOpen || preview !== null;

  // 日漫从右往左翻：左侧留白是下一页，普通模式左侧是上一页
  const mangaSideSwap = isComic && comicMode === 'manga';

  const handleReaderClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const press = pressOriginRef.current;
    pressOriginRef.current = null;
    if (press && (Math.abs(e.clientX - press.x) > 6 || Math.abs(e.clientY - press.y) > 6)) return;
    if (window.getSelection()?.toString().trim()) return;
    const side = detectSideAt(e.clientX, e.clientY);
    if (side) {
      if (e.detail > 1) {
        e.stopPropagation();
        return;
      }
      if (showChrome) {
        setChromeVisible(false);
        setChromeHover(false);
      }
      const next = mangaSideSwap ? side === 'left' : side === 'right';
      stepReaderPage(next ? 1 : -1);
      e.stopPropagation();
      return;
    }
    if (!showChrome) return;
    const target = e.target as HTMLElement;
    if (target.closest('button,a,input,textarea,select,label,[role="button"],.ant-slider,.ant-select,.ant-popover,.ant-dropdown,.ant-drawer,.ant-modal,.ant-tooltip,.reader-header,.reader-nav,.audio-bar,.reader-fab-group,.reader-search,.reader-hotzones,.narration-stage,.para-comment,.mini-player')) return;
    if (target.closest('.reader-paged,.reader-page-view,.reader-body,.reader-text,.comic-strip,.comic-paged,.comic-view,.comic-page-block,.comic-img')) {
      setChromeVisible(false);
      setChromeHover(false);
    }
  };

  const comicAutoRead = useAutoRead({
    enabled: autoRun && isComic,
    suspended: autoSuspended,
    mode: comicMode,
    dwellMs: settings.autoReadMs,
    bodyRef: comicBodyRef,
    resetKey: `${bookId}:${comicCurPage?.key || currentId}`,
    // 交给排版组件自己推：上下模式对齐到下一张图，左右模式走完整翻页动画。
    onStep: () => comicAdvanceRef.current?.() ?? false,
    onNextPage: comicAppend,
    onNextChapter: comicAppend,
  });

  // 小说自动阅读
  // 翻页模式：每拍翻一页（走 PagedView 的 flip，和点按一样有翻页动画）；
  // 滚动模式：交给钩子滚大半屏。
  // 两种模式都在这里判「是不是已经到全书最后一页」，到了就把开关关掉，
  // 不然定时器会一直空转——用户看着没动静，设置里却还写着在自动阅读
  const pageInfoRef = useRef(pageInfo);
  pageInfoRef.current = pageInfo;
  const autoNovelNextChapter = useCallback(() => {
    const { chapters: list, currentId: cur } = useReader.getState();
    const idx = list.findIndex((c) => c.id === cur);
    if (idx < 0 || idx + 1 >= list.length) {
      setAutoRun(false);
      return;
    }
    goChapter(1);
  }, [goChapter]);
  const autoNovelNextPage = useCallback(() => {
    const { chapters: list, currentId: cur } = useReader.getState();
    const idx = list.findIndex((c) => c.id === cur);
    const atLastChapter = idx >= 0 && idx + 1 >= list.length;
    const { page, count } = pageInfoRef.current;
    // 最后一章最后一页：PagedView 的 flip 到头只会空转，这里先收手
    if (atLastChapter && page + 1 >= count) {
      setAutoRun(false);
      return;
    }
    pagedRef.current?.next();
  }, []);

  const novelAutoRead = useAutoRead({
    enabled: autoRun && !isComic && segments.length > 0,
    suspended: autoSuspended,
    mode: 'vertical',
    dwellMs: settings.autoReadMs,
    bodyRef,
    resetKey: `${bookId}:${paged ? 'page' : 'scroll'}:${currentId}:${paged ? `${pageInfo.page}/${pageInfo.count}` : '0'}:${autoCycleReset}`,
    // 不传 onStep：小说没有排版组件那种「下一张图在哪」的信息，
    // 滚动交给钩子自己 scrollBy，翻页交给 onNextPage
    onNextPage: paged ? autoNovelNextPage : undefined,
    onNextChapter: autoNovelNextChapter,
    onEnd: () => setAutoRun(false),
  });
  const autoReadHandle = isComic ? comicAutoRead : novelAutoRead;

  // 用户手动滚动/拖动只重置本页周期，不关闭自动阅读；菜单暂停由 autoSuspended 负责。
  // 刻意不监听 pointerup：惯性滑行期间不重置周期，避免进度条跳回右端。
  useEffect(() => {
    if (!autoRun) return;
    const host = isComic
      ? (comicMode === 'vertical'
        ? comicBodyRef.current
        : containerRef.current?.querySelector<HTMLElement>('.comic-paged'))
      : (paged
        ? containerRef.current?.querySelector<HTMLElement>('.reader-paged')
        : bodyRef.current);
    if (!host) return;
    const reset = () => bumpAutoCycle();
    host.addEventListener('wheel', reset, { passive: true });
    host.addEventListener('touchmove', reset, { passive: true });
    host.addEventListener('pointerdown', reset);
    return () => {
      host.removeEventListener('wheel', reset);
      host.removeEventListener('touchmove', reset);
      host.removeEventListener('pointerdown', reset);
    };
  }, [autoRun, isComic, comicMode, paged, currentId, comicCurPage?.key, segments.length, bumpAutoCycle]);

  /** 连读条的最新引用：onIndex 要保持稳定（ComicView 有 memo，换引用整条重画） */
  const comicPagesRef = useRef(comicPages);
  comicPagesRef.current = comicPages;

  /**
   * 正在等某一话进条：
   *
   * 点了下一章、或者自动阅读要接下一话时，目标章还没下载完，连读条上根本没有它，
   * 这时 ComicView 报上来的下标只能是「当前条上最靠边的那张」，一旦收下就把
   * comicPos 改回旧章，紧接着「当前页不属于当前章就 setCurrent」又掰回去，
   * 两个 effect 对着推，地址栏就一直抖。等目标章真的进条了再收。
   */
  const pendingChRef = useRef<{ ch: string; at: number } | null>(null);
  /** 等某一话进条，最多等 6 秒——拉不到就放行，不然页面会卡在那儿不能翻 */
  const markPending = (ch: string) => { pendingChRef.current = { ch, at: Date.now() }; };

  /** 滑到条上第 i 张：记下它属于哪一话的第几页，位置就不会被接章 / 裁章带偏 */
  const comicOnIndex = useCallback((i: number) => {
    const pend = pendingChRef.current;
    if (pend) {
      if (Date.now() - pend.at < 6000) return;
      pendingChRef.current = null;
    }
    const p = comicPagesRef.current[i];
    if (!p) return;
    setComicPos((cur) => (
      cur.ch === p.chapterId && cur.page === p.page ? cur : { ch: p.chapterId, page: p.page }
    ));
  }, []);

  // 目标章进条了就解除等待：此后 onIndex 报什么都照收
  useEffect(() => {
    const pend = pendingChRef.current;
    if (!pend) return;
    if (comicPages.some((p) => p.chapterId === pend.ch)) pendingChRef.current = null;
  }, [comicPages]);

  // 从目录 / 上一章 / 下一章跳进来：位置落回这一话的第一张。
  // （以前是「任何一次换章都 setComicIndex(0)」，跨章连读时章一往前滚就被拽回第一张）
  useEffect(() => {
    if (!isComic || !currentId) return;
    setComicPos((p) => (p.ch === currentId ? p : { ch: currentId, page: 0 }));
  }, [currentId, isComic]);

  // 读到哪一话就把章节流跟过去：右下角章号、阅读进度、听书都读 currentId
  useEffect(() => {
    if (!isComic || !comicCurPage) return;
    if (comicCurPage.chapterId !== currentId) setCurrent(comicCurPage.chapterId);
  }, [isComic, comicCurPage, currentId, setCurrent]);

  // 提前把下一话接上，让连读条永远比当前位置多出几页。
  // 有了这几页，翻到章末那一刻下一页已经在条上，动画能一路滑进下一话，
  // 不会先停一下、等新章到了再"啪"地跳过去。
  //
  // 提前量 = 预载张数 + 2：轨道要往后铺「预载」张，接章必须比这个更早，
  // 否则最后几张滑到轨道边上时下一话还没到，那里就是空白。
  useEffect(() => {
    if (!isComic || !comicPages.length) return;
    if (comicIndex >= comicPages.length - (settings.comicPreload + 2)) appendNext();
  }, [isComic, comicIndex, comicPages.length, appendNext, settings.comicPreload]);

  // 往上翻同样提前接：接完下标会整体后移，位置靠「章 + 页」算，画面不会动
  useEffect(() => {
    if (!isComic || !comicPages.length) return;
    if (comicIndex <= settings.comicPreload + 1) prependPrev();
  }, [isComic, comicIndex, comicPages.length, prependPrev, settings.comicPreload]);

  // 漫画滚动时收起工具栏；页边热区、Tab 或右上角手势可再次唤出
  useEffect(() => {
    if (!isComic) return;
    const hide = () => setChromeVisible(false);
    window.addEventListener('wheel', hide, { passive: true });
    window.addEventListener('touchmove', hide, { passive: true });
    return () => {
      window.removeEventListener('wheel', hide);
      window.removeEventListener('touchmove', hide);
    };
  }, [isComic]);

  // 工具栏露出后留足操作时间；鼠标离开工具栏后重新完整计时
  useEffect(() => {
    if (!chromeVisible || chromeHover || audioHold) return;
    const t = window.setTimeout(() => setChromeVisible(false), 6500);
    return () => window.clearTimeout(t);
  }, [chromeVisible, chromeHover, audioHold]);

  // 目录里给已缓存的章打勾，换书或缓存变化时重拉
  const refreshCached = useCallback(() => {
    if (!bookId) return;
    api.chapterCached(bookId).then((ids) => setCachedIds(new Set(ids))).catch(() => undefined);
  }, [bookId]);
  useEffect(() => {
    if (!bookId) return;
    refreshCached();
  }, [bookId, refreshCached, chapters.length]);

  const fontStack = fontStackOf(settings.fontFamily, fontsReady);
  const readerThemeStyle = useMemo(() => readerThemeVars(settings.theme, appDark), [settings.theme, appDark]);
  const readerAntd = useMemo(() => readerAntdTheme(readerThemeStyle), [readerThemeStyle]);
  const curIdx = chapters.findIndex((c) => c.id === currentId);
  const curChapter = chapters[curIdx];
  const curReady = segments.some((g) => g.chapter.id === currentId && g.status === 'ready');
  // 自动阅读要有内容可走：漫画得有页、小说得有正文。没内容时把开关灰掉
  const autoDisabled = isComic ? comicPages.length === 0 : segments.length === 0;

  // 鼠标按住拖动 + 滚轮加速度：上下模式漫画和小说滚动模式都适用，松手带尾速惯性、慢速精确停
  // （只碰滚动容器、已钳到 scroll 范围；触摸放行原生；翻页与左右模式不挂）
  useDragScroll(bodyRef, !isComic && !paged, segments.length);
  useDragScroll(comicBodyRef, isComic && comicMode === 'vertical', comicPages.length);
  useAccelWheel(bodyRef, !isComic && !paged, segments.length); // 小说滚动模式（.reader-body）
  useAccelWheel(comicBodyRef, isComic && comicMode === 'vertical', comicPages.length); // 漫画上下模式（.comic-strip）

  // 底部导航：漫画按「页」滑（整条连读），小说按「章」滑
  const navSliderMax = isComic ? Math.max(0, comicPages.length - 1) : Math.max(0, chapters.length - 1);
  const navSliderValue = isComic ? Math.min(comicIndex, navSliderMax) : Math.max(0, curIdx);
  const navSliderTip = (v: number) => (isComic
    ? `第 ${v + 1} / ${comicPages.length} 页`
    : chapters[v]?.title || '');
  const navSliderPick = (v: number) => {
    if (isComic) {
      const p = comicPages[v];
      if (p) setComicPos({ ch: p.chapterId, page: p.page });
      return;
    }
    if (chapters[v] && v !== curIdx) {
      jump(chapters[v]);
      syncAudioChapter(chapters[v].id);
    }
  };
  const comicLoading = isComic && !!comicPrep && comicPrep.done < comicPrep.total;
  const openingBook = !isComic && !loadError && segments.length === 0;
  const navLoading = isComic ? comicLoading : (!curReady && !openingBook);
  const navPageLabel = openingBook
    ? ''
    : navLoading
    ? (comicLoading
      ? `正在加载本话 ${comicPrep?.done ?? 0} / ${comicPrep?.total ?? 0} 页`
      : '正在加载本章…')
    : isComic
      ? (comicPages.length ? `第 ${comicIndex + 1} / ${comicPages.length} 页` : '暂无页面')
      : paged
        ? `第 ${pageInfo.page + 1} / ${pageInfo.count} 页`
        : `${Math.round(progress * 100)}%`;
  const showAutoFollowHud = listening && !isComic;
  const autoFollowStatus = autoHold && autoCountdown > 0
    ? `自动跟随：${autoCountdown}秒后`
    : '自动跟随：停止';

  return (
    <ConfigProvider theme={readerAntd} getPopupContainer={() => containerRef.current || document.body}>
      <div
        className={`reader-container${listening ? ' listening' : ''}${pointerIdle ? ' pointer-idle' : ''}`}
        ref={containerRef}
        data-reader-hover="none"
        data-reader-theme={settings.theme === 'auto' ? undefined : settings.theme}
        style={{
          ['--para-spacing' as string]: `${settings.paraSpacing}em`,
          ['--para-indent' as string]: settings.indent ? '2em' : '0',
        }}
        onPointerDown={(e) => {
          pressOriginRef.current = { x: e.clientX, y: e.clientY };
          if (e.pointerType === 'mouse') wakePointer();
          if (isAudioControlTarget(e.target)) {
            // 听书条、主播分集面板里的上一集/下一集/选集都是明确的音频指令，
            // 不能当成“用户在翻正文”而触发自动暂停，否则要等 5 秒才跟过去。
            suppressListenRevealUntilRef.current = 0;
            manualAudioPageTurnRef.current = false;
            if (scrollAudioTurnRef.current) {
              window.clearTimeout(scrollAudioTurnRef.current.timer);
              scrollAudioTurnRef.current = null;
            }
            if (pagedAudioTurnRef.current) {
              window.clearTimeout(pagedAudioTurnRef.current.timer);
              pagedAudioTurnRef.current = null;
            }
            releaseAutoHold();
            return;
          }
          markUserBusy();
        }}
        onPointerEnter={(e) => {
          if (e.pointerType === 'mouse') wakePointer();
        }}
        onPointerMove={(e) => {
          if (!isAudioControlTarget(e.target)) markUserBusy();
          if (e.pointerType !== 'mouse') return;
          wakePointer();
          const side = detectSideAt(e.clientX, e.clientY);
          setSideHot((prev) => (prev === side ? prev : side));
        }}
        onWheel={(e) => {
          if (!isAudioControlTarget(e.target)) markUserBusy();
          setSideHot((prev) => (prev === null ? prev : null));
        }}
        onMouseLeave={() => {
          showPointer();
          releaseAutoHold();
          setSideHot((prev) => (prev === null ? prev : null));
        }}
        onClick={handleReaderClick}
        onDoubleClick={(e) => {
          if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
          const root = containerRef.current;
          if (!root) return;
          const hit = resolveReaderPointerHit(root, e.clientX, e.clientY);
          if (hit.kind !== 'paragraph' || !hit.paragraph) return;
          const p = hit.paragraph;
          const ch = p.closest<HTMLElement>('[data-seg]')?.dataset.seg;
          if (!ch) return;
          const seg = useReader.getState().segments.find((g) => g.chapter.id === ch);
          const raw = Number(p.dataset.para) || 0;
          const idx = p.classList.contains('reader-chapter-title') ? TITLE_PARA : Math.max(0, seg?.paraIdx[raw] ?? 0);
          startListenFrom(ch, idx);
          e.stopPropagation();
        }}
      >
        <AutoReadProgressBar handle={autoReadHandle} active={autoRun} pauseReasons={pauseReasons} />
        {createPortal(
          <div
            className={`reader-hotzones${pointerIdle ? ' pointer-idle' : ''}${showChrome ? ' chrome-visible' : ''}${readerLayerOpen ? ' layer-open' : ''}${readerOverlayOpen ? ' overlay-open' : ''}`}
            data-reader-hotzones
            aria-label="页边快捷手势"
            style={readerThemeStyle}
          >
            {[
              ['top-left', '返回', handleReaderBack],
              ['top-right', '菜单', () => setChromeVisible(true)],
              ['bottom-left', '切换配色', cycleReaderTheme],
            ].map(([id, label, action]) => (
              <div key={id as string} className={`reader-hotzone-slot reader-hotzone-slot-${id}`}>
                <button
                  type="button"
                  className={`reader-hotzone reader-hotzone-${id}`}
                  data-reader-hotzone={id as string}
                  aria-label={label as string}
                  onClick={action as () => void}
                >
                  <span className="reader-hotzone-shade" />
                </button>
                <span className="reader-hotzone-hint">{label as string}</span>
              </div>
            ))}
            <div
              className="reader-hotzone-slot reader-hotzone-slot-bottom-right is-reserved"
              data-reader-hotzone="bottom-right"
              aria-hidden="true"
            >
              <span className="reader-hotzone-shade" />
            </div>
          </div>,
          document.body,
        )}
        <div className={`reader-sidezone reader-sidezone-left${sideHot === 'left' ? ' active' : ''}`} aria-hidden="true">
          <span className="reader-sidezone-shade" />
          <span className="reader-sidezone-hint">{mangaSideSwap ? '下一页' : '上一页'}</span>
        </div>
        <div className={`reader-sidezone reader-sidezone-right${sideHot === 'right' ? ' active' : ''}`} aria-hidden="true">
          <span className="reader-sidezone-shade" />
          <span className="reader-sidezone-hint">{mangaSideSwap ? '上一页' : '下一页'}</span>
        </div>

        <div
          className={`reader-header${showChrome ? '' : ' hidden'}`}
          onMouseEnter={() => setChromeHover(true)}
          onMouseLeave={() => setChromeHover(false)}
          style={isMac && !fullScreen ? { paddingLeft: 88 } : undefined}
        >
          <button className="reader-tool" onClick={handleReaderBack}>← 返回</button>
          <button className="reader-tool" title="目录（T）" onClick={() => setTocOpen(true)}>
            <UnorderedListOutlined />
          </button>
          <span className="reader-title">
            {curChapter?.title || ''}
          </span>
          <div className="reader-tools">
            <button
              className={`reader-tool${marked ? ' marked' : ''}`}
              title={marked ? '删除书签（B）' : '添加书签（B）'}
              onClick={toggleBookmark}
            >
              <BookmarkIcon filled={marked} />
            </button>
            <button
              className={`reader-tool${inShelf ? ' active' : ''}`}
              title={inShelf ? '取消收藏（从书架移除）' : '加入书架'}
              onClick={toggleShelf}
            >
              {inShelf ? <StarFilled /> : <StarOutlined />}
            </button>
            {api.canOffline && (
              <button
                className={`reader-tool${cachedIds.size > 0 ? ' active' : ''}`}
                title="离线缓存：自己选章节范围存到本地"
                onClick={() => setCacheOpen(true)}
              >
                <CloudDownloadOutlined />
              </button>
            )}
            <button
              className="reader-tool"
              title="书籍详情"
              onClick={() => bookId && nav(`/book/${bookId}`)}
            >
              <InfoCircleOutlined />
            </button>
            {!isComic && (
              <button
                className={`reader-tool${listening ? ' active' : ''}`}
                title={listening ? '关闭听书' : '听书'}
                onClick={() => (listening ? useAudio.getState().close() : startListen())}
              >
                <CustomerServiceOutlined />
              </button>
            )}
            <button
              className="reader-tool"
              title={fullScreen ? '退出全屏（F11）' : '全屏（F11）'}
              onClick={() => api.toggleFullScreen()}
            >
              {fullScreen ? <FullscreenExitOutlined /> : <FullscreenOutlined />}
            </button>
            <Popover
              content={(
                <div className="reader-themed-popover" style={readerThemeStyle}>
                  <SettingsPanel comic={isComic} canPage={comicPaged} />
                </div>
              )}
              overlayInnerStyle={{
                background: readerThemeStyle['--bg-primary'],
                color: readerThemeStyle['--text-primary'],
                border: `1px solid ${readerThemeStyle['--border']}`,
              }}
              trigger="click"
              placement="bottomRight"
              arrow={false}
              open={settingsOpen}
              onOpenChange={(open) => {
                setSettingsOpen(open);
                if (!open) closeChromeForAuto();
              }}
            >
              <button className="reader-tool reader-aa" title="阅读设置">Aa</button>
            </Popover>
          </div>
        </div>

        {/* 判「有没有东西可看」要用连读条，不是当前章：
            接下一话时当前章还在加载，可条上上一话的图还在，
            这时候整块换成 loading 会把画面白一下，连读就断在那儿了 */}
        {isComic && !comicPages.length ? (
          <div className="comic-loading">
            {curSeg?.status === 'error' ? (
              <>
                <span>这一章没能加载出来</span>
                <button className="comic-retry" onClick={() => retry(currentId)}>
                  重新加载
                </button>
              </>
            ) : curSeg?.status === 'ready' && !comicImages.length ? (
              <>
                <span>这一章没有可显示的图片</span>
                <button className="comic-retry" onClick={() => retry(currentId)}>
                  重新加载
                </button>
              </>
            ) : (
              <>
                <InlineLoading text={`正在加载本话 ${comicPrep?.done ?? 0} / ${comicPrep?.total ?? 0} 页`} />
                <ProgressBar value={comicPrep && comicPrep.total ? comicPrep.done / comicPrep.total : undefined} />
              </>
            )}
          </div>
        ) : isComic ? (
          <ComicView
            pages={comicPages}
            mode={comicMode}
            view={settings.comicView}
            width={comicWidth}
            zoom={zoom}
            index={comicIndex}
            settled={comicSettled}
            onIndex={comicOnIndex}
            /* 到条头条尾：接上一话 / 下一话，位置由 comicPos 钉住，
               不再 jump 整章重开——那样就会闪回下一话第一张 */
            onMore={(dir) => {
              if (dir > 0) comicAppend();
              else comicPrepend();
            }}
            bodyRef={comicBodyRef}
            advanceRef={comicAdvanceRef}
            onRetry={(columnId) => retry(columnId)}
            preload={settings.comicPreload}
          />
        ) : paged && segments.length > 0 ? (
          <PagedView
            ref={pagedRef}
            seg={segments.find((g) => g.chapter.id === currentId)}
            settings={{ ...settings, fontSize: effFontSize }}
            fullScreen={fullScreen}
            zoom={zoom}
            fontStack={fontStack}
            loggedIn={loggedIn}
            onComment={onComment}
            onRetry={retry}
            onLogin={openLogin}
            pending={pendingRef}
            onPosition={onPagedPosition}
            onPageChange={(page, count) => {
              setPageInfo({ page, count });
              // 翻页时收起工具栏
              setChromeVisible(false);
            }}
            onEdge={(dir) => turnChapter(dir, dir < 0)}
            marked={marks.get(currentId)}
          />
        ) : (
        <div className="reader-body" ref={bodyRef} onScroll={onScroll}>
          {segments.length === 0 ? (
            loadError ? (
              // 目录/详情失败时给出可读的原因和重试入口，不要一直转圈
              <div className="reader-empty">
                <InfoCircleOutlined className="reader-empty-icon" />
                <div className="reader-empty-text">{loadError}</div>
                <button className="reader-empty-btn" onClick={() => { void loadChapters(bookId!); }}>
                  重新加载
                </button>
              </div>
            ) : (
              <div className="reader-opening" role="status" aria-live="polite">
                <div className="reader-opening-book" aria-hidden="true">
                  <span className="reader-opening-cover left" />
                  <span className="reader-opening-cover right" />
                  <span className="reader-opening-page left" />
                  <span className="reader-opening-page right" />
                  <span className="reader-opening-spine" />
                  {[1, 2, 3].map((leaf) => (
                    <span key={leaf} className={`reader-opening-leaf reader-opening-leaf-${leaf}`}>
                      <span className="reader-opening-leaf-face front" />
                      <span className="reader-opening-leaf-face back" />
                    </span>
                  ))}
                </div>
                <div className="reader-opening-title">正在翻开书页</div>
                <div className="reader-opening-hint">正在整理章节内容…</div>
              </div>
            )
          ) : (
            <div
              className="reader-text"
              style={{
                fontSize: effFontSize,
                lineHeight: settings.lineHeight,
                fontFamily: fontStack,
                ['--reader-zoom' as string]: zoom,
                ['--figure-base-max' as string]: `min(${Math.min(settings.pageWidth - 64, 680)}px, calc(100vw - 64px))`,
                ['--reader-width' as string]: `${settings.pageWidth}px`,
              }}
            >
              {segments.map((seg) => (
                <SegmentView
                  key={seg.chapter.id}
                  seg={seg}
                  fontStack={fontStack}
                  loggedIn={loggedIn}
                  onComment={onComment}
                  onRetry={retry}
                  onLogin={openLogin}
                  marked={marks.get(seg.chapter.id)}
                />
              ))}
            </div>
          )}
        </div>
        )}

        <div className="reader-bottom-status">
          {paged && showAutoFollowHud && (
            <div className="auto-follow-status">{autoFollowStatus}</div>
          )}
          {curIdx >= 0 && curReady && (
            <div className="reader-progress">
              第 {curIdx + 1}/{chapters.length} 章 · 本章 {isComic
                ? `${(comicCurPage?.page ?? 0) + 1}/${comicCurPage?.total ?? 0} 页`
                : paged
                  ? `${pageInfo.page + 1}/${pageInfo.count} 页`
                  : `${Math.round(progress * 100)}%`}
            </div>
          )}
        </div>
        {!paged && showAutoFollowHud && (
          <div className="auto-follow-status left">{autoFollowStatus}</div>
        )}

        <div
          className={`reader-nav${showChrome || navLoading ? '' : ' hidden'}`}
          onMouseEnter={() => setChromeHover(true)}
          onMouseLeave={() => setChromeHover(false)}
        >
          {/* 功能区和页数选择分成两块独立浮条，互不挤占 */}
          <div className="reader-nav-block reader-nav-actions">
            {/* 自动阅读的开关：速度在设置面板里调，这里只留一个播放/暂停 */}
            <button
              className={`reader-auto${autoRun ? ' running' : ''}`}
              onClick={() => {
                const next = !autoRun;
                setAutoRun(next);
                if (next) {
                  setChromeVisible(false);
                  setChromeHover(false);
                }
              }}
              title={autoRun ? '暂停自动阅读' : '自动阅读'}
              disabled={autoDisabled}
            >
              {autoRun ? <PauseOutlined /> : <CaretRightOutlined />}
              <span>自动</span>
            </button>
            <button onClick={() => setTocOpen(true)}>目录</button>
            <button onClick={() => goChapter(-1)} disabled={curIdx <= 0}>上一章</button>
            <button onClick={() => goChapter(1)} disabled={curIdx < 0 || curIdx >= chapters.length - 1}>下一章</button>
          </div>
          <div className="reader-nav-block reader-nav-pager">
            <Slider
              className="reader-slider"
              min={0}
              max={navSliderMax}
              value={preview ?? navSliderValue}
              disabled={navSliderMax < 1}
              tooltip={{ formatter: (v) => (v === undefined ? '' : navSliderTip(v)) }}
              onChange={setPreview}
              onChangeComplete={(v) => {
                setPreview(null);
                closeChromeForAuto();
                navSliderPick(v);
              }}
            />
            {navPageLabel && (
              <span className={`reader-nav-page${navLoading ? ' busy' : ''}`}>
                {navLoading && <i className="reader-nav-busy-dot" aria-hidden="true" />}
                {navPageLabel}
              </span>
            )}
          </div>
        </div>

        {searchOpen && (
          <SearchBar
            onClose={() => {
              setSearchOpen(false);
              closeChromeForAuto();
            }}
            getRoot={() => document.querySelector(`.reader-container [data-seg="${CSS.escape(currentId)}"]`)}
            version={segments.find((g) => g.chapter.id === currentId)}
            isAhead={(range) => {
              const r = range.getBoundingClientRect();
              if (paged) {
                const view = document.querySelector('.reader-page-view')?.getBoundingClientRect();
                return !view || r.left >= view.left - 1;
              }
              const body = bodyRef.current;
              return !body || r.top >= body.getBoundingClientRect().top;
            }}
            onReveal={(range) => {
              if (paged) return pagedRef.current?.reveal(range);
              const body = bodyRef.current;
              if (!body) return;
              const r = range.getBoundingClientRect();
              const b = body.getBoundingClientRect();
              body.scrollTop += r.top - b.top - body.clientHeight / 2;
            }}
          />
        )}

        <ZoomHint value={zoomHint} />
        {bookId && listening && <AudioBar hidden={!showChrome} onHoldChange={setAudioHold} />}

        {/* ?para= 定位后的一次性高亮 */}
        <style>{PARA_FLASH_CSS}</style>

        {/* 正文右下角圆形按钮：听（开始/关闭听书） + 剧（有短剧改编时出现）
            跟底栏一起收：菜单收起时这两个圆钮也一起消失，不再浮在正文上 */}
        {!isComic && bookId && showChrome && (
          <div className="reader-fab-group">
            <button
              className={`reader-fab listen${listening ? ' active' : ''}`}
              title={listening ? '关闭听书' : '开始听书'}
              onClick={() => (listening ? useAudio.getState().close() : startListen())}
            >
              <span>听</span>
            </button>
            <DramaJumpButton bookId={bookId} />
          </div>
        )}

        <TocDrawer
          open={tocOpen}
          onClose={() => {
            setTocOpen(false);
            closeChromeForAuto();
          }}
          // 自动阅读时关闭抽屉连同工具栏一起收起，随后从原进度恢复
          bookTitle={bookTitle}
          chapters={chapters}
          currentId={currentId}
          onSelect={(c) => {
            if (c.id === currentId) return;
            jump(c);
            syncAudioChapter(c.id);
          }}
          bookmarks={bookmarks}
          onSelectBookmark={(b) => {
            const ch = chapters.find((c) => c.id === b.chapterId);
            if (!ch) return;
            jump(ch, b.para);
            const seg = segments.find((g) => g.chapter.id === ch.id);
            syncAudioChapter(ch.id, Math.max(0, seg?.paraIdx[b.para] ?? 0));
          }}
          onRemoveBookmark={removeBookmark}
          topInset={isMac && !fullScreen}
          cachedIds={cachedIds}
        />

        {api.canOffline && bookId && (
          <OfflineCachePanel
            open={cacheOpen}
            onClose={() => {
              setCacheOpen(false);
              closeChromeForAuto();
            }}
            bookId={bookId}
            bookTitle={bookTitle || curChapter?.title || ''}
            cover={shelfBook?.cover || ''}
            comic={isComic}
            comicLayout={currentComicInfo?.layout}
            chapters={chapters}
            onCachedChange={refreshCached}
          />
        )}

        {bookId && (commentCh || currentId) && (
          <CommentDrawer
            bookId={bookId}
            bookAuthor={currentComicInfo?.author || shelfBook?.author || ''}
            itemId={commentCh || currentId}
            para={commentPara}
            onClose={() => {
              setCommentPara(null);
              closeChromeForAuto();
            }}
            onPosted={(idx) => {
              addCommentCount(commentCh, idx);
              setCommentPara((p) => p && { ...p, count: p.count + 1 });
            }}
          />
        )}
      </div>
    </ConfigProvider>
  );
}
