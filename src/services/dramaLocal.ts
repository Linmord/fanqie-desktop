import { patchAppState, readAppState } from './appState';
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
const STATE_KEY = 'dramaHistory';
const PROGRESS_STATE_KEY = 'dramaProgress';
const LIMIT = 80;
const WATCH_PREFIX = 'fanqie.drama.watch.v1.';
const WATCH_LIMIT_SECONDS = 365 * 24 * 60 * 60;

function watchKey(seriesId: string, userId: string) {
  return `${WATCH_PREFIX}${encodeURIComponent(userId || 'guest')}.${encodeURIComponent(seriesId)}`;
}

/** 当前账号在这部剧上的本地累计观看秒数，发送评论时随 watch_duration 回传。 */
export function readDramaWatchSeconds(seriesId: string, userId: string): number {
  if (!seriesId) return 0;
  try {
    const seconds = Number(localStorage.getItem(watchKey(seriesId, userId))) || 0;
    return Math.max(0, Math.floor(seconds));
  } catch {
    return 0;
  }
}

/** 只累加实际播放期间的墙钟时间，忽略暂停、倍速和失效跳转。 */
export function addDramaWatchSeconds(seriesId: string, userId: string, delta: number): number {
  if (!seriesId || !Number.isFinite(delta) || delta <= 0) return readDramaWatchSeconds(seriesId, userId);
  try {
    const key = watchKey(seriesId, userId);
    const previous = Math.max(0, Number(localStorage.getItem(key)) || 0);
    const next = Math.min(WATCH_LIMIT_SECONDS, previous + Math.min(delta, 30));
    localStorage.setItem(key, String(next));
    return Math.floor(next);
  } catch {
    return readDramaWatchSeconds(seriesId, userId);
  }
}

export function readLocalDramaHistory(): LocalDramaRecord[] {
  const saved = readAppState()[STATE_KEY];
  if (Array.isArray(saved)) return normalizeDramaRecords(saved);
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

function normalizeDramaRecords(value: unknown): LocalDramaRecord[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((it): it is LocalDramaRecord => !!it && typeof it === 'object' && !!it.seriesId)
    .sort((a, b) => (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0))
    .slice(0, LIMIT);
}

function writeLocalDramaHistory(items: LocalDramaRecord[]) {
  void patchAppState({ [STATE_KEY]: items.slice(0, LIMIT) });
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

/**
 * 把云端阅读历史里的短剧进度并进本地：云端 updatedAt 更新才覆盖，
 * 同时回填 dramaProgress，打开剧集页就能从云端那一秒续播。
 */
export function importCloudDramaProgress(items: BookshelfItem[]): LocalDramaRecord[] {
  const old = readLocalDramaHistory();
  const byId = new Map(old.map((it) => [it.seriesId, it]));
  const touched: LocalDramaRecord[] = [];

  for (const item of items) {
    const book = item.book;
    if (!book || (!book.drama && !book.seriesId)) continue;
    const seriesId = book.seriesId || book.id;
    const index = Number(item.videoIndex) || 0;
    if (!seriesId || index < 1) continue;

    const prev = byId.get(seriesId);
    const at = item.updatedAt || item.readAt || '';
    if (prev && (Date.parse(prev.updatedAt) || 0) >= (Date.parse(at) || 0)) continue;

    const record: LocalDramaRecord = {
      seriesId,
      title: book.title || prev?.title || '',
      cover: book.cover || prev?.cover || '',
      intro: book.description || prev?.intro || '',
      index,
      total: Number(book.episodeCount) || prev?.total || 0,
      videoId: item.lastReadChapterId || prev?.videoId || '',
      time: Math.max(0, (Number(item.videoPositionMs) || 0) / 1000),
      updatedAt: at || new Date().toISOString(),
    };
    byId.set(seriesId, record);
    touched.push(record);
  }

  if (!touched.length) return old;
  const next = [...byId.values()]
    .sort((a, b) => (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0))
    .slice(0, LIMIT);
  writeLocalDramaHistory(next);

  const saved = readAppState()[PROGRESS_STATE_KEY];
  const map = saved && typeof saved === 'object'
    ? { ...(saved as Record<string, { videoId: string; index: number; time: number }>) }
    : {};
  for (const record of touched) {
    if (!record.videoId) continue;
    map[record.seriesId] = { videoId: record.videoId, index: record.index, time: record.time };
  }
  void patchAppState({ [PROGRESS_STATE_KEY]: map });
  return next;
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
