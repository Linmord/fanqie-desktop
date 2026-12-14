import type { Book, BookshelfItem } from '@/types';
import {
  mergeLocalAudioHistory,
  readLocalAudioHistory,
  type LocalAudioRecord,
} from './audioLocal';
import {
  mergeLocalDramaHistory,
  readLocalDramaHistory,
  type LocalDramaRecord,
} from './dramaLocal';

export type RecentKind = 'comic' | 'novel' | 'drama';

export const RECENT_KINDS: RecentKind[] = ['comic', 'novel', 'drama'];

export const RECENT_LABELS: Record<RecentKind, string> = {
  comic: '漫画',
  novel: '小说',
  drama: '短剧',
};

export interface RecentEntry {
  item: BookshelfItem;
  kind: RecentKind;
  at: number;
}

export type RecentBuckets = Record<RecentKind, RecentEntry[]>;

const timeOf = (iso: string) => Date.parse(iso) || 0;

/** 两边书目字段拼一份完整的；显式 false 保留，只有缺失时才用另一边的值。 */
function mergeBook(primary: Book, fallback: Book): Book {
  const book = { ...fallback, ...primary };
  book.title = primary.title || fallback.title;
  book.author = primary.author || fallback.author;
  book.cover = primary.cover || fallback.cover;
  book.description = primary.description || fallback.description;
  book.category = primary.category || fallback.category;
  book.latestChapter = primary.latestChapter || fallback.latestChapter;
  book.status = primary.status || fallback.status;
  book.wordCount = primary.wordCount || fallback.wordCount;
  book.comic = primary.comic ?? fallback.comic;
  book.comicCandidate = primary.comicCandidate ?? fallback.comicCandidate;
  book.comicLayout = primary.comicLayout ?? fallback.comicLayout;
  book.audio = primary.audio ?? fallback.audio;
  book.drama = primary.drama ?? fallback.drama;
  book.seriesId = primary.seriesId || fallback.seriesId;
  return book;
}

function hasProgress(item: BookshelfItem): boolean {
  if (item.book.drama) return !!item.book.seriesId;
  return !!item.lastReadChapterId;
}

/**
 * 合并云端历史与本地书架。
 *
 * 云端历史覆盖没加入书架、只点开过的书；书架条目带本地章内进度（lastReadParaIndex）。
 * 两边同一本书取较新的阅读进度，但不拿「刚加入书架、还没读」的空进度盖掉历史进度。
 */
function mergeShelf(history: BookshelfItem[], shelf: BookshelfItem[]): BookshelfItem[] {
  const merged = new Map(history.map((item) => [item.book.id, item]));

  for (const item of shelf) {
    const prev = merged.get(item.book.id);
    if (!prev) {
      merged.set(item.book.id, item);
      continue;
    }

    const itemNewer = timeOf(item.updatedAt) >= timeOf(prev.updatedAt);
    const keep = itemNewer ? item : prev;
    const other = itemNewer ? prev : item;
    const book = mergeBook(keep.book, other.book);
    if (hasProgress(keep) || !hasProgress(other)) {
      merged.set(item.book.id, { ...keep, book });
      continue;
    }
    merged.set(item.book.id, {
      ...keep,
      book,
      lastReadChapterId: other.lastReadChapterId,
      lastReadChapterTitle: other.lastReadChapterTitle,
      lastReadParaIndex: other.lastReadParaIndex,
      progress: other.progress,
      updatedAt: other.updatedAt,
    });
  }

  return [...merged.values()];
}

function kindOf(item: BookshelfItem): RecentKind | null {
  if (item.book.drama) {
    return item.book.seriesId ? 'drama' : null;
  }
  if (!item.lastReadChapterId) return null;
  return item.book.comic ? 'comic' : 'novel';
}

/**
 * 汇总三组最近记录。
 *
 * 数据全部来自现有链路：云端 api.history / 本地书架进度 / 本地短剧观看记录 / 本地听书记录，
 * 不另存访问时间，排序沿用各链路已有的 updatedAt。
 */
export function collectRecent(
  history: BookshelfItem[],
  shelf: BookshelfItem[],
  localDrama: LocalDramaRecord[] = readLocalDramaHistory(),
  localAudio: LocalAudioRecord[] = readLocalAudioHistory(),
): RecentBuckets {
  const merged = mergeLocalDramaHistory(
    mergeLocalAudioHistory(mergeShelf(history, shelf), localAudio),
    localDrama,
  );
  const buckets: RecentBuckets = { comic: [], novel: [], drama: [] };

  for (const item of merged) {
    const kind = kindOf(item);
    if (!kind) continue;
    buckets[kind].push({ item, kind, at: timeOf(item.updatedAt) });
  }

  for (const kind of RECENT_KINDS) {
    buckets[kind].sort((a, b) => b.at - a.at);
  }
  return buckets;
}

export function recentProgressText(entry: RecentEntry): string {
  const { item, kind } = entry;
  if (kind === 'drama') {
    return item.lastReadChapterTitle ? `看到：${item.lastReadChapterTitle}` : '继续观看';
  }
  if (item.lastReadChapterTitle) {
    return `${kind === 'comic' ? '看到' : '读到'}：${item.lastReadChapterTitle}`;
  }
  return '继续阅读';
}

/** 最近条目对应的路由：短剧回播放页，书/漫画回上次读到的章节，缺进度才回详情页。 */
export function recentHref(entry: RecentEntry): string {
  const { book, lastReadChapterId } = entry.item;
  if (entry.kind === 'drama' && book.seriesId) return `/drama/${book.seriesId}`;
  if (lastReadChapterId) return `/reader/${book.id}/${lastReadChapterId}`;
  return `/book/${book.id}`;
}

/** 2026-11-29T18:29:14Z → 今天 18:29 / 昨天 18:29 / 11-27 18:29 / 2025-11-27 */
export function recentTimeText(iso: string): string {
  const t = Date.parse(iso);
  if (!t) return '';
  const d = new Date(t);
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (d.toDateString() === now.toDateString()) return `今天 ${hm}`;
  const yesterday = new Date(now.getTime() - 86400000);
  if (d.toDateString() === yesterday.toDateString()) return `昨天 ${hm}`;
  if (d.getFullYear() === now.getFullYear()) return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hm}`;
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
