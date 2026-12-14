import type { Book, BookshelfItem } from '@/types';

/** 本地短剧观看记录：云端阅读历史只收书，短剧进度靠这份清单补进「历史」。 */
export interface LocalDramaRecord {
  seriesId: string;
  title: string;
  cover: string;
  intro: string;
  /** 第几集，从 1 开始 */
  index: number;
  /** 总集数 */
  total: number;
  videoId: string;
  /** 当前集播放到第几秒 */
  time: number;
  updatedAt: string;
}

const KEY = 'fanqie.drama.history.v1';
const LIMIT = 80;

export function readLocalDramaHistory(): LocalDramaRecord[] {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || '[]');
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((it): it is LocalDramaRecord => !!it && typeof it === 'object' && !!it.seriesId)
      .sort((a, b) => (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0));
  } catch {
    return [];
  }
}

function writeLocalDramaHistory(items: LocalDramaRecord[]) {
  try {
    localStorage.setItem(KEY, JSON.stringify(items.slice(0, LIMIT)));
  } catch {
    /* 存不下只影响本地历史，不影响播放 */
  }
}

export function rememberDramaWatch(input: Omit<LocalDramaRecord, 'updatedAt'>) {
  if (!input.seriesId) return;
  const old = readLocalDramaHistory();
  const prev = old.find((it) => it.seriesId === input.seriesId);
  const record: LocalDramaRecord = {
    ...prev,
    ...input,
    title: input.title || prev?.title || '',
    cover: input.cover || prev?.cover || '',
    intro: input.intro || prev?.intro || '',
    total: Math.max(input.total || 0, prev?.total || 0),
    updatedAt: new Date().toISOString(),
  };
  writeLocalDramaHistory([record, ...old.filter((it) => it.seriesId !== input.seriesId)]);
}

function dramaBook(record: LocalDramaRecord, prev?: Book): Book {
  return {
    ...(prev ?? {}),
    id: record.seriesId,
    title: record.title || prev?.title || '短剧',
    author: '',
    cover: record.cover || prev?.cover || '',
    description: record.intro || prev?.description || '',
    category: '短剧',
    wordCount: 0,
    status: '连载中',
    latestChapter: '',
    drama: true,
    seriesId: record.seriesId,
    episodeCount: record.total || prev?.episodeCount,
  };
}

/** 把本地短剧观看记录并进历史列表；已有同 ID 条目也要强制修回剧对象。 */
export function mergeLocalDramaHistory(
  cloud: BookshelfItem[],
  local: LocalDramaRecord[],
): BookshelfItem[] {
  const merged = new Map(cloud.map((item) => [item.book.id, item]));

  for (const record of local) {
    const at = Date.parse(record.updatedAt) || 0;
    const prev = merged.get(record.seriesId);
    const progress = record.total > 0 ? Math.min(1, record.index / record.total) : 0;
    const book = dramaBook(record, prev?.book);
    const title = record.index > 0 ? `第${record.index}集` : '';
    if (!prev) {
      merged.set(record.seriesId, {
        book,
        lastReadChapterId: record.videoId,
        lastReadChapterTitle: title,
        progress,
        addedAt: record.updatedAt,
        updatedAt: record.updatedAt,
      });
      continue;
    }
    if (at >= (Date.parse(prev.updatedAt) || 0)) {
      merged.set(record.seriesId, {
        ...prev,
        book,
        lastReadChapterId: record.videoId,
        lastReadChapterTitle: title,
        progress,
        updatedAt: record.updatedAt,
      });
    } else {
      merged.set(record.seriesId, { ...prev, book });
    }
  }

  return [...merged.values()].sort(
    (a, b) => (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0),
  );
}
