import { create } from 'zustand';
import type { Book, BookshelfItem } from '@/types';
import * as api from '@/services/api';
import { useAccount } from '@/stores/account';
import { importCloudDramaProgress } from '@/services/dramaLocal';
import { toastError, toastOk } from '@/utils/toast';

interface BookshelfState {
  items: BookshelfItem[];
  loading: boolean;
  syncing: boolean;
  load: () => Promise<void>;
  sync: () => Promise<void>;
  uploadLocal: () => Promise<void>;
  add: (book: Book) => Promise<void>;
  remove: (bookId: string) => Promise<void>;
  updateProgress: (bookId: string, chapterId: string, chapterTitle: string, index: number, total: number) => Promise<void>;
  savePosition: (bookId: string, chapterId: string, paraIndex: number) => Promise<void>;
  isInShelf: (bookId: string) => boolean;
}

const loggedIn = () => !!useAccount.getState().user;

function isDramaBook(book?: Book) {
  return !!book && (!!book.drama || !!book.seriesId);
}

/** 云端书架为准；同一本书本地读得更新时保留本地进度 */
function merge(cloud: BookshelfItem[], local: BookshelfItem[]): BookshelfItem[] {
  const localMap = new Map(local.map((i) => [i.book.id, i]));
  const cloudIds = new Set(cloud.map((i) => i.book.id));
  const merged = cloud
    .map((c) => {
      const l = localMap.get(c.book.id);
      if (!l) return c;
      const book = { ...l.book, ...Object.fromEntries(Object.entries(c.book).filter(([, v]) => v !== '' && v !== 0)) } as Book;
      // 云端书目是漫画判定的权威来源：非漫画必须清掉本地旧缓存里的误判，
      // 否则 Re:Zero 这类图文小说升级后仍会一直带着「漫」角标。
      if (!c.book.comic) {
        book.comic = false;
        delete book.comicLayout;
      }
      const localNewer = !!l.lastReadChapterId && (!c.lastReadChapterId || l.updatedAt > c.updatedAt);
      const sameChapter = c.lastReadChapterId === l.lastReadChapterId;
      return localNewer
        ? { ...c, book, lastReadChapterId: l.lastReadChapterId, lastReadChapterTitle: l.lastReadChapterTitle, lastReadParaIndex: l.lastReadParaIndex, progress: l.progress, updatedAt: l.updatedAt }
        : { ...c, book, lastReadChapterTitle: c.lastReadChapterTitle || (sameChapter ? l.lastReadChapterTitle : ''), lastReadParaIndex: sameChapter ? l.lastReadParaIndex : undefined };
    });
  const localOnly = local
    .filter((l) => !cloudIds.has(l.book.id) && (isDramaBook(l.book) || l.book.audio))
    .sort((a, b) => (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0));
  return [...merged, ...localOnly];
}

export const useBookshelf = create<BookshelfState>((set, get) => ({
  items: [],
  loading: false,
  syncing: false,

  load: async () => {
    set({ loading: get().items.length === 0 });
    const items = await api.getBookshelf();
    set({ items, loading: false });
    if (loggedIn()) await get().sync();
  },

  /** 拉取云书架，覆盖本地（本地作为离线缓存） */
  sync: async () => {
    if (get().syncing) return;
    set({ syncing: true });
    try {
      const cloud = await api.getCloudShelf();
      importCloudDramaProgress(cloud);
      const items = await api.replaceBookshelf(merge(cloud, await api.getBookshelf()));
      set({ items });
    } catch (err) {
      toastError(err, '书架同步失败');
    } finally {
      set({ syncing: false });
    }
  },

  /** 登录后把本地独有的书传到云书架，再拉取合并 */
  uploadLocal: async () => {
    try {
      const local = await api.getBookshelf();
      const cloudIds = new Set((await api.getCloudShelf()).map((i) => i.book.id));
      const pending = local.filter((i) => !cloudIds.has(i.book.id));
      // 倒序加入，保持本地书架的先后顺序
      for (const item of [...pending].reverse()) {
        if (isDramaBook(item.book)) await api.addVideoToCloudShelf(item.book.id);
        else await api.addToCloudShelf(item.book.id);
      }
      if (pending.length) toastOk(`已把本地 ${pending.length} 本书同步到番茄书架`);
    } catch (err) {
      toastError(err, '上传本地书架失败');
    }
    await get().sync();
  },

  add: async (book) => {
    let cloudError: unknown;
    const drama = isDramaBook(book);
    if (loggedIn()) {
      try {
        if (drama) await api.addVideoToCloudShelf(book.id);
        else await api.addToCloudShelf(book.id);
      } catch (err) {
        cloudError = err;
      }
    }
    const now = new Date().toISOString();
    const items = await api.addToBookshelf({
      book,
      lastReadChapterId: '',
      lastReadChapterTitle: '',
      progress: 0,
      addedAt: now,
      updatedAt: now,
    });
    set({ items });
    if (cloudError) toastError(cloudError, drama ? '短剧收藏失败，已保存到本机书架' : '云端书架添加失败，已保存到本机书架');
  },

  remove: async (bookId) => {
    let cloudError: unknown;
    const existing = get().items.find((i) => i.book.id === bookId);
    const drama = isDramaBook(existing?.book);
    if (loggedIn() && drama) {
      try {
        await api.removeVideoFromCloudShelf(bookId);
      } catch (err) {
        cloudError = err;
      }
      // 兼容旧版本把 series_id 加进小说书架留下的污染条目；删不到也不影响取消收藏。
      api.removeFromCloudShelf(bookId).catch(() => undefined);
    } else if (loggedIn()) {
      try {
        await api.removeFromCloudShelf(bookId);
      } catch (err) {
        cloudError = err;
      }
    }
    const items = await api.removeFromBookshelf(bookId);
    set({ items });
    if (cloudError) toastError(cloudError, drama ? '短剧取消收藏失败，已从本机书架移除' : '云端书架移除失败，已从本机书架移除');
  },

  updateProgress: async (bookId, chapterId, chapterTitle, index, total) => {
    const progress = total > 0 ? Math.min(1, (index + 1) / total) : 0;
    const prev = get().items.find((i) => i.book.id === bookId);
    const items = await api.updateBookshelfItem(bookId, {
      lastReadChapterId: chapterId,
      lastReadChapterTitle: chapterTitle,
      progress,
      // 换章从头读；同一章重新打开保留章内位置
      ...(prev?.lastReadChapterId !== chapterId && { lastReadParaIndex: 0 }),
    });
    set({ items });
    if (loggedIn() && !isDramaBook(prev?.book)) {
      // 进度同步失败不打扰阅读，下次同步时以本地较新的进度为准
      api.updateCloudProgress(bookId, chapterId, index, progress).catch((err) => console.warn('进度同步失败', err));
    }
  },

  savePosition: async (bookId, chapterId, paraIndex) => {
    const prev = get().items.find((i) => i.book.id === bookId);
    if (!prev || prev.lastReadChapterId !== chapterId || prev.lastReadParaIndex === paraIndex) return;
    const items = await api.updateBookshelfItem(bookId, { lastReadParaIndex: paraIndex });
    set({ items });
  },

  isInShelf: (bookId) => get().items.some((i) => i.book.id === bookId),
}));
