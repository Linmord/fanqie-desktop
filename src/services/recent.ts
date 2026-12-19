import type { Book, BookshelfItem } from '@/types';
import {
  readLocalAudioHistory,
  type LocalAudioRecord,
} from './audioLocal';
import {
  mergeLocalDramaHistory,
  readLocalDramaHistory,
  type LocalDramaRecord,
} from './dramaLocal';

export type RecentKind = 'comic' | 'novel' | 'drama' | 'audio';

export const RECENT_KINDS: RecentKind[] = ['comic', 'novel', 'audio', 'drama'];

export const RECENT_LABELS: Record<RecentKind, string> = {
  comic: '漫画',
  novel: '小说',
  audio: '听书',
  drama: '短剧',
};

export interface RecentEntry {
  item: BookshelfItem;
  kind: RecentKind;
  at: number;
  audioRecord?: LocalAudioRecord;
}

const RECENT_LIMIT = 15;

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

function audioItem(record: LocalAudioRecord): BookshelfItem {
  const listenedAt = record.listenedAt || record.updatedAt;
  const episodeIndex = Math.max(0, Number(record.episodeIndex) || 0);
  const episodeTotal = Math.max(0, Number(record.episodeTotal) || 0);
  const progress = episodeTotal > 0
    ? Math.min(1, (episodeIndex + 1) / episodeTotal)
    : record.chapters > 0
      ? Math.min(1, (record.chapterIndex + 1) / record.chapters)
      : 0;
  return {
    book: { ...record.book, audio: true },
    lastReadChapterId: record.chapterId || record.episodeId || '',
    lastReadChapterTitle: record.episodeTitle || record.chapterTitle,
    progress,
    addedAt: listenedAt,
    updatedAt: listenedAt,
  };
}

export function collectRecent(
  history: BookshelfItem[],
  shelf: BookshelfItem[],
  localDrama: LocalDramaRecord[] = readLocalDramaHistory(),
  localAudio: LocalAudioRecord[] = readLocalAudioHistory(),
): RecentEntry[] {
  const entries = new Map<string, RecentEntry>();
  const put = (entry: RecentEntry) => {
    const key = `${entry.kind}:${entry.item.book.id}`;
    const previous = entries.get(key);
    if (!previous || entry.at >= previous.at) entries.set(key, entry);
  };

  for (const item of mergeShelf(history, shelf)) {
    let kind: RecentKind | null = null;
    if (item.book.drama) kind = item.book.seriesId ? 'drama' : null;
    else if (!item.lastReadChapterId) continue;
    else if (item.book.audio) kind = 'audio';
    else if (item.book.comic) kind = 'comic';
    else kind = 'novel';
    if (!kind) continue;
    put({ item, kind, at: timeOf(item.updatedAt) });
  }

  for (const record of localAudio) {
    if (!record.listenedAt && !record.chapterId && !record.episodeTitle) continue;
    const listenedAt = record.listenedAt || record.updatedAt;
    put({
      item: audioItem(record),
      kind: 'audio',
      at: timeOf(listenedAt),
      audioRecord: record,
    });
  }

  for (const item of mergeLocalDramaHistory([], localDrama)) {
    put({ item: { ...item, book: { ...item.book, drama: true } }, kind: 'drama', at: timeOf(item.updatedAt) });
  }

  return [...entries.values()]
    .sort((a, b) => b.at - a.at)
    .slice(0, RECENT_LIMIT);
}

export function recentProgressText(entry: RecentEntry): string {
  const { item, kind } = entry;
  if (kind === 'drama') {
    return item.lastReadChapterTitle ? `看到：${item.lastReadChapterTitle}` : '继续观看';
  }
  if (kind === 'audio') {
    return item.lastReadChapterTitle ? `听到：${item.lastReadChapterTitle}` : '继续收听';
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
  if (entry.kind === 'audio') {
    const textId = book.novelId && book.novelId !== book.id ? book.novelId : book.id;
    const query = new URLSearchParams({ listen: '1' });
    const abook = entry.audioRecord?.abookId
      || (entry.audioRecord?.toneKey?.startsWith('abook:') ? entry.audioRecord.toneKey.slice(6) : '')
      || book.audioBookId
      || '';
    if (abook) query.set('abook', abook);
    return `/reader/${encodeURIComponent(textId)}?${query.toString()}`;
  }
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
