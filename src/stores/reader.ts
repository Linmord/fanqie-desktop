import { create } from 'zustand';
import type { Chapter, ComicImage, ComicQuality, ReaderSettings } from '@/types';
import * as api from '@/services/api';
import { loadChapters as catalogChapters } from '@/services/catalog';
import { clampReaderZoom, DEFAULT_SETTINGS, normalizeSettings } from '@/components/Reader/options';
import { humanizeError } from '@/utils/toast';
import { isShortContent } from '@/components/Reader/text';

/** 章节流里的一章：正文按章加载，加载失败的章节停在流里显示占位卡 */
export interface Segment {
  chapter: Chapter;
  status: 'loading' | 'ready' | 'error';
  content: string;
  fontCss: string;
  paraIdx: number[];
  commentStats: Record<string, number>;
  error?: string;
  /** 漫画章：逐张图；有值时正文按图片渲染，不显示段落 */
  images: ComicImage[];
}

interface ChapterData {
  content: string;
  fontCss: string;
  paraIdx: number[];
  images: ComicImage[];
  quality: ComicQuality;
}

/** 当前章前后各保留几章，更远的从 DOM 卸载 */
const KEEP = 2;
/**
 * 漫画连读条上要铺很远：预载调到最高时一条上横跨好几话，
 * 按 KEEP=2 裁就会一边接章一边把刚铺好的话裁掉，页面立刻见白。
 * 所以漫画单独用这个大一点的保留量（够覆盖预载上限 + 前后各一话来缓冲）。
 */
const KEEP_COMIC = 6;
/** 正文缓存的章数：卸载后再滚回来、或预取的下一章，都直接从这里取 */
const CACHE_SIZE = 10;

const cache = new Map<string, Promise<ChapterData>>();

function fetchChapter(
  id: string,
  force = false,
  quality: ComicQuality = 'high',
): Promise<ChapterData> {
  const key = `${quality}:${id}`;
  const hit = cache.get(key);
  if (hit && !force) {
    // 刷新 LRU 顺序
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }
  if (hit) cache.delete(key);
  const p = api.chapterContent(id, force, quality).then((r) => {
    // 漫画章只有图片没有正文，不能按正文判空
    const images = r.images || [];
    if (!r.content && images.length === 0) throw new Error('未能获取正文，可能需要登录或网络异常');
    return {
      content: r.content || '',
      fontCss: r.fontCss || '',
      paraIdx: r.paraIdx || [],
      images,
      quality,
    };
  });
  // 失败的请求不留在缓存里，重试时重新发
  p.catch(() => cache.delete(key));
  cache.set(key, p);
  while (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value!);
  return p;
}

/** 提前取正文进缓存：目录（整本书网页，很大）还没回来时，已知章节 id 的正文可以先行请求 */
export function prefetchChapter(id: string, quality: ComicQuality = 'high'): void {
  if (id) fetchChapter(id, false, quality).catch(() => {});
}

const loadingSeg = (chapter: Chapter): Segment => ({
  chapter, status: 'loading', content: '', fontCss: '', paraIdx: [], commentStats: {}, images: [],
});

interface ReaderState {
  bookId: string;
  chapters: Chapter[];
  /** 已渲染的连续章节，按章节顺序 */
  segments: Segment[];
  /** 视口顶部所在的章 */
  currentId: string;
  /** 目录/详情取失败时的原因。以前这里只往控制台丢一个未捕获的拒绝，
   *  界面上就是「正在打开…」无限转圈——断网、书不存在、服务端报错都长一个样。 */
  loadError: string;
  settings: ReaderSettings;

  loadChapters: (bookId: string) => Promise<void>;
  /** 清空章节流，从指定章重新开始 */
  openAt: (chapter: Chapter) => void;
  appendNext: () => void;
  prependPrev: () => void;
  retry: (chapterId: string) => Promise<void>;
  setCurrent: (chapterId: string) => void;
  addCommentCount: (chapterId: string, paraIndex: number) => void;
  reset: () => void;
  loadSettings: () => Promise<void>;
  updateSettings: (patch: Partial<ReaderSettings>) => Promise<void>;
}

export const useReader = create<ReaderState>((set, get) => {
  const patchSeg = (id: string, patch: Partial<Segment>) =>
    set((s) => ({ segments: s.segments.map((g) => (g.chapter.id === id ? { ...g, ...patch } : g)) }));

  const indexOf = (id: string) => get().chapters.findIndex((c) => c.id === id);

  const load = (chapter: Chapter) => {
    const requestedQuality = get().settings.comicQuality;
    fetchChapter(chapter.id, false, requestedQuality).then(
      (d) => {
        if (get().settings.comicQuality !== requestedQuality) {
          if (get().segments.some((g) => g.chapter.id === chapter.id)) load(chapter);
          return;
        }
        patchSeg(chapter.id, { status: 'ready', ...d });
        // 段评数单独拉，失败不影响阅读
        if (d.paraIdx.length) {
          api.commentStats(chapter.id)
            .then((commentStats) => patchSeg(chapter.id, { commentStats }))
            .catch((err) => console.warn('段评数加载失败:', err));
        }
        // 流的末尾这章好了，就把下一章正文先取进缓存，滚到底时直接接上
        const { segments, chapters } = get();
        if (segments[segments.length - 1]?.chapter.id === chapter.id) {
          const next = chapters[indexOf(chapter.id) + 1];
          if (next) fetchChapter(next.id, false, get().settings.comicQuality).catch(() => {});
        }
      },
      (err: Error) => patchSeg(chapter.id, { status: 'error', error: humanizeError(err, '本章加载失败') }),
    );
  };

  const reloadComicSegments = async (quality: ComicQuality) => {
    const targets = get().segments.filter((g) => g.images.length > 0);
    await Promise.all(targets.map(async (seg) => {
      try {
        const d = await fetchChapter(seg.chapter.id, true, quality);
        if (get().settings.comicQuality !== quality) return;
        patchSeg(seg.chapter.id, { status: 'ready', ...d });
      } catch (err) {
        if (get().settings.comicQuality !== quality) return;
        patchSeg(seg.chapter.id, {
          status: 'ready',
          error: humanizeError(err as Error, '图片刷新失败'),
        });
      }
    }));
  };

  return {
    bookId: '',
    chapters: [],
    segments: [],
    currentId: '',
    loadError: '',
    settings: DEFAULT_SETTINGS,

    loadChapters: async (bookId) => {
      // 已经有同一本书的目录就不清空重拉：从正文退回目录页再点进来，
      // 目录（几百章）会白屏一两秒，缓存里有的直接用
      if (get().bookId === bookId && get().chapters.length) return;
      set({ bookId, chapters: [], segments: [], currentId: '', loadError: '' });
      try {
        const chapters = await catalogChapters(bookId);
        // 等目录的这段时间里可能已经切到别的书了，别把旧数据盖上去
        if (get().bookId !== bookId) return;
        set({ chapters });
      } catch (err) {
        // 不往控制台丢未捕获的拒绝：阅读页要靠这个字段画错误卡，不然永远是转圈
        if (get().bookId !== bookId) return;
        set({ loadError: humanizeError(err, '目录加载失败') });
      }
    },

    openAt: (chapter) => {
      set({ segments: [loadingSeg(chapter)], currentId: chapter.id });
      load(chapter);
    },

    appendNext: () => {
      const { segments, chapters } = get();
      const last = segments[segments.length - 1];
      if (last?.status !== 'ready') return;
      const next = chapters[indexOf(last.chapter.id) + 1];
      if (!next) return;
      set({ segments: [...segments, loadingSeg(next)] });
      load(next);
    },

    prependPrev: () => {
      const { segments, chapters } = get();
      const first = segments[0];
      if (first?.status !== 'ready') return;
      const prev = chapters[indexOf(first.chapter.id) - 1];
      if (!prev) return;
      set({ segments: [loadingSeg(prev), ...segments] });
      load(prev);
    },

    /**
     * 重新拉一章。
     *
     * 以前只在 status === 'error' 时生效，可真正麻烦的是另一种情况：
     * 请求成功了、但正文和图片都是空的（上游那一刻没给图），这份「成功」的
     * 空结果被缓存下来，之后每次进来都直接复用它——用户看到的就是
     * 「本章没有图片」或者一片空白，怎么重进都没用。
     * 现在空结果也算要重试。
     */
    retry: (chapterId) => {
      const seg = get().segments.find((g) => g.chapter.id === chapterId);
      if (!seg) return Promise.resolve();
      // ready 但正文明显偏少 = 疑似服务端/网络截断的半章，同样允许重拉
      const empty = !seg.content && (seg.images?.length || 0) === 0;
      const short = seg.status === 'ready' && !empty && isShortContent(seg.content);
      const comicImages = seg.status === 'ready' && !seg.content && (seg.images?.length || 0) > 0;
      if (seg.status !== 'error' && !(seg.status === 'ready' && (empty || short || comicImages))) {
        return Promise.resolve();
      }
      // 单张漫画重试时保留旧图继续显示，避免整条连读突然缩掉一话。
      if (!comicImages) patchSeg(chapterId, { status: 'loading', error: undefined });
      return fetchChapter(chapterId, true, get().settings.comicQuality).then(
        (d) => {
          // 重拉后仍然偏少，保留 ready 但标记为疑似截断，供 UI 提示可再重试
          patchSeg(chapterId, { status: 'ready', ...d });
        },
        (err: Error) => {
          if (comicImages) patchSeg(chapterId, { status: 'ready', error: humanizeError(err, '图片刷新失败') });
          else patchSeg(chapterId, { status: 'error', error: humanizeError(err, '本章加载失败') });
        },
      );
    },

    // 换章时顺带卸载离当前章太远的章节
    setCurrent: (chapterId) => {
      const { segments, currentId } = get();
      if (chapterId === currentId) return;
      const i = segments.findIndex((g) => g.chapter.id === chapterId);
      if (i < 0) return;
      // 漫画一条条上横跨好几话，用大一点的保留量，不然接章接一张裁一张
      const isComic = segments.some((g) => g.images.length > 0 && !g.content);
      const keep = isComic ? KEEP_COMIC : KEEP;
      const from = Math.max(0, i - keep);
      const kept = segments.slice(from, i + keep + 1);
      set({ currentId: chapterId, ...(kept.length !== segments.length && { segments: kept }) });
    },

    addCommentCount: (chapterId, paraIndex) => {
      const seg = get().segments.find((g) => g.chapter.id === chapterId);
      if (seg) patchSeg(chapterId, { commentStats: { ...seg.commentStats, [paraIndex]: (seg.commentStats[paraIndex] || 0) + 1 } });
    },

    reset: () => set({ segments: [], currentId: '', loadError: '' }),

    loadSettings: async () => {
      const prevQuality = get().settings.comicQuality;
      const settings = normalizeSettings(await api.getSettings());
      set({ settings });
      if (settings.comicQuality !== prevQuality) {
        await reloadComicSegments(settings.comicQuality);
      }
    },

    // 先改界面再落盘，调字号时不用等 IPC
    updateSettings: async (patch) => {
      const prevQuality = get().settings.comicQuality;
      const settings = {
        ...get().settings,
        ...patch,
        ...(patch.readerZoom !== undefined ? { readerZoom: clampReaderZoom(patch.readerZoom) } : {}),
        ...(patch.comicZoom !== undefined ? { comicZoom: clampReaderZoom(patch.comicZoom) } : {}),
        ...(patch.followAudio !== undefined ? { followAudioAuto: patch.followAudio } : {}),
      };
      set({ settings });
      await api.saveSettings(settings);
      if (settings.comicQuality !== prevQuality) {
        await reloadComicSegments(settings.comicQuality);
      }
    },
  };
});
