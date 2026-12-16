import { patchAppState, readAppState } from './appState';
import type { Book, BookshelfItem } from '@/types';

/** 本地听书记录：服务端历史不收听书进度，这里补一份最近收听与音频缓存清单。 */
export interface LocalAudioRecord {
  book: Book;
  chapterId: string;
  chapterTitle: string;
  chapterIndex: number;
  chapters: number;
  updatedAt: string;
  /** 后端按文件实际核对过的已缓存章节 */
  cachedChapterIds: string[];
  abookId?: string;
  toneKey?: string;
  toneLabel?: string;
  chapterCache?: Record<string, string[]>;
  episodeCache?: Record<string, string[]>;
  episodeId?: string;
  episodeTitle?: string;
  episodeIndex?: number;
  /** 有声书全部分集数，主播离线卡按集算进度时用（缺省回退章节数） */
  episodeTotal?: number;
}

/** 后端逐章 stat 后的音频缓存结果 */
export interface AudioCacheItem {
  chapterId: string;
  exists: boolean;
  bytes: number;
}

export interface AudioCacheStats {
  toneId: string;
  total: number;
  cached: number;
  bytes: number;
  items: AudioCacheItem[];
}

export interface AudioCacheClearResult {
  removed: number;
  bytes: number;
  skipped: string[];
}

interface RememberAudio {
  bookId: string;
  bookTitle: string;
  chapterId: string;
  chapterTitle: string;
  chapterIndex: number;
  chapters: number;
  book?: Book | null;
  abookId?: string | null;
  toneKey?: string;
  toneLabel?: string;
  episodeId?: string | null;
  episodeTitle?: string | null;
  episodeIndex?: number | null;
}

const KEY = 'fanqie.audio.local.v1';
const STATE_KEY = 'audioHistory';
const LIMIT = 40;
const MAX_CACHED_CHAPTERS = 2000;

const fallbackBook = (bookId: string, bookTitle: string, book?: Partial<Book> | null): Book => ({
  ...(book ?? {}),
  id: bookId,
  title: book?.title || bookTitle || bookId,
  author: book?.author || '',
  cover: book?.cover || '',
  description: book?.description || '',
  category: book?.category || '',
  wordCount: book?.wordCount || 0,
  status: book?.status || '连载中',
  latestChapter: book?.latestChapter || '',
  audio: true,
});

export function readLocalAudioHistory(): LocalAudioRecord[] {
  const saved = readAppState()[STATE_KEY];
  if (Array.isArray(saved)) return normalizeAudioRecords(saved);
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || '[]');
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((it): it is LocalAudioRecord => !!it && typeof it === 'object' && !!it.book?.id)
      .sort((a, b) => (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0));
  } catch {
    return [];
  }
}

export function audioRecordCacheIDs(record: LocalAudioRecord): string[] {
  if (record.abookId) {
    const episodes = record.episodeCache?.[record.abookId] || [];
    if (episodes.length) return episodes;
    if (record.toneKey && record.chapterCache && record.toneKey in record.chapterCache) {
      return record.chapterCache[record.toneKey] || [];
    }
    return [];
  }
  if (record.toneKey && record.chapterCache && record.toneKey in record.chapterCache) {
    return record.chapterCache[record.toneKey] || [];
  }
  return record.cachedChapterIds || [];
}

function normalizeAudioRecords(value: unknown): LocalAudioRecord[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((it): it is LocalAudioRecord => !!it && typeof it === 'object' && !!it.book?.id)
    .sort((a, b) => (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0))
    .slice(0, LIMIT);
}

function writeLocalAudioHistory(items: LocalAudioRecord[]) {
  void patchAppState({ [STATE_KEY]: items.slice(0, LIMIT) });
  try {
    localStorage.setItem(KEY, JSON.stringify(items.slice(0, LIMIT)));
  } catch {
    /* 存不下只影响本地历史与离线清单，不影响播放 */
  }
}

export function rememberAudioListen(input: RememberAudio) {
  const old = readLocalAudioHistory().find((it) => it.book.id === input.bookId);
  const switchedFromNarrator = !input.abookId && !!old?.abookId;
  const cached = new Set(switchedFromNarrator
    ? (input.toneKey ? old?.chapterCache?.[input.toneKey] || [] : [])
    : old?.cachedChapterIds || []);
  const cachedChapterIds = [...cached].slice(-MAX_CACHED_CHAPTERS);
  const record: LocalAudioRecord = {
    book: fallbackBook(input.bookId, input.bookTitle, input.book || old?.book),
    chapterId: input.chapterId,
    chapterTitle: input.chapterTitle,
    chapterIndex: Math.max(0, input.chapterIndex),
    chapters: Math.max(0, input.chapters),
    updatedAt: new Date().toISOString(),
    cachedChapterIds,
    abookId: input.abookId === null ? undefined : input.abookId ?? old?.abookId,
    toneKey: input.toneKey ?? old?.toneKey,
    toneLabel: input.toneLabel ?? old?.toneLabel,
    chapterCache: old?.chapterCache,
    episodeCache: old?.episodeCache,
    episodeId: input.episodeId === null ? undefined : input.episodeId ?? old?.episodeId,
    episodeTitle: input.episodeTitle === null ? undefined : input.episodeTitle ?? old?.episodeTitle,
    episodeIndex: input.episodeIndex === null ? undefined : input.episodeIndex ?? old?.episodeIndex,
    episodeTotal: old?.episodeTotal,
  };
  writeLocalAudioHistory([
    record,
    ...readLocalAudioHistory().filter((it) => it.book.id !== input.bookId),
  ]);
}

/** 离线下载成功后只补缓存章节，不动「上次听到」的位置和时间。 */
export function rememberAudioDownload(input: {
  bookId: string;
  bookTitle: string;
  chapterId: string;
  chapterTitle: string;
  chapterIndex: number;
  chapters: number;
  scope?: 'chapters' | 'episodes';
  abookId?: string;
  toneKey?: string;
  toneLabel?: string;
}) {
  const all = readLocalAudioHistory();
  const old = all.find((it) => it.book.id === input.bookId);
  const episodeMode = input.scope === 'episodes';
  const narrator = episodeMode || !!input.abookId || !!input.toneKey?.startsWith('abook:');
  const abookId = narrator ? (input.abookId || old?.abookId || '') : '';
  const staleEpisodeChapter = !!old
    && ((episodeMode && old.chapterId === input.chapterId)
      || (old.episodeCache?.[old.abookId || ''] || []).includes(old.chapterId));
  const base: LocalAudioRecord = old ? {
    ...old,
    ...(staleEpisodeChapter ? { chapterId: '', chapterTitle: '', chapterIndex: 0 } : {}),
  } : {
    book: fallbackBook(input.bookId, input.bookTitle),
    chapterId: episodeMode ? '' : input.chapterId,
    chapterTitle: episodeMode ? '' : input.chapterTitle,
    chapterIndex: episodeMode ? 0 : input.chapterIndex,
    chapters: input.chapters,
    updatedAt: new Date().toISOString(),
    cachedChapterIds: [],
  };
  const cached = new Set(episodeMode ? [] : base.cachedChapterIds);
  if (!episodeMode) cached.add(input.chapterId);
  const episodeCache = { ...(base.episodeCache || {}) };
  const chapterCache = { ...(base.chapterCache || {}) };
  if (episodeMode && abookId) {
    episodeCache[abookId] = [...new Set([...(episodeCache[abookId] || []), input.chapterId])]
      .slice(-MAX_CACHED_CHAPTERS);
  } else if (input.toneKey) {
    chapterCache[input.toneKey] = [...new Set([...(chapterCache[input.toneKey] || []), input.chapterId])]
      .slice(-MAX_CACHED_CHAPTERS);
  }
  const record: LocalAudioRecord = {
    ...base,
    book: { ...base.book, audio: true },
    chapters: Math.max(base.chapters, input.chapters),
    cachedChapterIds: episodeMode ? base.cachedChapterIds : [...cached].slice(-MAX_CACHED_CHAPTERS),
    abookId: abookId || undefined,
    toneKey: input.toneKey || base.toneKey,
    toneLabel: input.toneLabel || base.toneLabel,
    chapterCache,
    episodeCache,
    ...(episodeMode ? {
      episodeId: base.episodeId || input.chapterId,
      episodeTitle: base.episodeTitle || input.chapterTitle,
      episodeIndex: base.episodeIndex ?? input.chapterIndex,
    } : (!narrator ? {
      episodeId: undefined,
      episodeTitle: undefined,
      episodeIndex: undefined,
    } : {})),
  };
  writeLocalAudioHistory([record, ...all.filter((it) => it.book.id !== input.bookId)]);
}

/** 用后端真实文件统计覆盖旧记录，清缓存或换设备后不会继续误报。 */
export function syncAudioDownloads(bookId: string, chapterIds: string[], toneKey?: string) {
  const all = readLocalAudioHistory();
  const index = all.findIndex((it) => it.book.id === bookId);
  if (index < 0) return;
  const ids = [...new Set(chapterIds)].slice(-MAX_CACHED_CHAPTERS);
  const old = all[index];
  const record: LocalAudioRecord = {
    ...old,
    cachedChapterIds: ids,
    ...(toneKey ? {
      chapterCache: { ...(old.chapterCache || {}), [toneKey]: ids },
    } : {}),
  };
  const next = [...all];
  next[index] = record;
  writeLocalAudioHistory(next);
}

export function syncAudioCacheSet(input: {
  bookId: string;
  chapterIds: string[];
  scope: 'chapters' | 'episodes';
  cacheKey: string;
  toneKey?: string;
  toneLabel?: string;
  book?: Partial<Book> | null;
  bookTitle?: string;
  /** 有声书全部分集数，仅 episodes 生效；用于离线卡按集算进度 */
  episodeTotal?: number;
}) {
  const all = readLocalAudioHistory();
  const old = all.find((record) => record.book.id === input.bookId);
  if (!old && input.chapterIds.length === 0) return;
  const episodeMode = input.scope === 'episodes';
  const staleEpisodeChapter = episodeMode && old
    && (input.chapterIds.includes(old.chapterId)
      || (old.episodeCache?.[input.cacheKey] || []).includes(old.chapterId));
  const base: LocalAudioRecord = old ? {
    ...old,
    ...(staleEpisodeChapter ? { chapterId: '', chapterTitle: '', chapterIndex: 0 } : {}),
  } : {
    book: fallbackBook(input.bookId, input.book?.title || input.bookTitle || input.bookId, input.book),
    chapterId: '',
    chapterTitle: '',
    chapterIndex: 0,
    chapters: 0,
    updatedAt: new Date().toISOString(),
    cachedChapterIds: [],
  };
  const ids = [...new Set(input.chapterIds)].slice(-MAX_CACHED_CHAPTERS);
  const book: Book = { ...base.book, id: input.bookId, audio: true };
  for (const [key, value] of Object.entries(input.book || {})) {
    if (value === undefined || value === null || value === '') continue;
    if (typeof value === 'number' && value <= 0) continue;
    if (typeof value === 'boolean' && !value) continue;
    (book as unknown as Record<string, unknown>)[key] = value;
  }
  if (input.bookTitle?.trim()) book.title = input.bookTitle.trim();
  book.id = input.bookId;
  book.audio = true;
  const record: LocalAudioRecord = {
    ...base,
    book,
    toneKey: input.toneKey || base.toneKey,
    toneLabel: input.toneLabel || base.toneLabel,
    abookId: input.scope === 'episodes' ? input.cacheKey : base.abookId,
    ...(episodeMode
      ? { episodeCache: { ...(base.episodeCache || {}), [input.cacheKey]: ids } }
      : { chapterCache: { ...(base.chapterCache || {}), [input.cacheKey]: ids } }),
  };
  if (episodeMode) {
    const totals = [input.episodeTotal || 0, ids.length];
    for (const items of Object.values(base.episodeCache || {})) totals.push(items.length);
    const total = Math.max(...totals);
    if (total > 0) record.episodeTotal = total;
  }
  if (episodeMode && !record.episodeId && ids.length) {
    record.episodeId = ids[0];
  }
  writeLocalAudioHistory([record, ...all.filter((it) => it.book.id !== input.bookId)]);
}

/** 只清除离线清单，不删除听书历史与上次收听位置。 */
export function forgetAudioDownloads(bookIds: string[]) {
  const ids = new Set(bookIds);
  if (!ids.size) return;
  const all = readLocalAudioHistory();
  let changed = false;
  const next = all.map((record) => {
    if (!ids.has(record.book.id)) return record;
    const hasCache = record.cachedChapterIds.length > 0
      || Object.values(record.chapterCache || {}).some((items) => items.length > 0)
      || Object.values(record.episodeCache || {}).some((items) => items.length > 0);
    if (!hasCache) return record;
    changed = true;
    return {
      ...record,
      cachedChapterIds: [],
      chapterCache: {},
      episodeCache: {},
    };
  });
  if (changed) writeLocalAudioHistory(next);
}

export function mergeLocalAudioHistory(
  cloud: BookshelfItem[],
  local: LocalAudioRecord[],
): BookshelfItem[] {
  const merged = new Map(cloud.map((item) => [item.book.id, item]));

  for (const record of local) {
    const at = Date.parse(record.updatedAt) || 0;
    const prev = merged.get(record.book.id);
    const progress = record.chapters > 0
      ? Math.min(1, (record.chapterIndex + 1) / record.chapters)
      : 0;
    if (!prev) {
      merged.set(record.book.id, {
        book: { ...record.book, audio: true },
        lastReadChapterId: record.chapterId,
        lastReadChapterTitle: record.chapterTitle,
        progress,
        addedAt: record.updatedAt,
        updatedAt: record.updatedAt,
      });
      continue;
    }

    const book = { ...prev.book, ...record.book, audio: true };
    if (at >= (Date.parse(prev.updatedAt) || 0)) {
      merged.set(record.book.id, {
        ...prev,
        book,
        lastReadChapterId: record.chapterId,
        lastReadChapterTitle: record.chapterTitle,
        progress,
        updatedAt: record.updatedAt,
      });
    } else {
      merged.set(record.book.id, { ...prev, book });
    }
  }

  return [...merged.values()].sort(
    (a, b) => (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0),
  );
}
