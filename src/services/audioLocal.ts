import type { Book, BookshelfItem } from '@/types';

/** 本地听书记录：服务端历史不收听书进度，这里补一份最近收听与音频缓存清单。 */
export interface LocalAudioRecord {
  book: Book;
  chapterId: string;
  chapterTitle: string;
  chapterIndex: number;
  chapters: number;
  updatedAt: string;
  /** 已经通过本客户端 TTS 播放并落到 audio 缓存目录的章节 */
  cachedChapterIds: string[];
}

interface RememberAudio {
  bookId: string;
  bookTitle: string;
  chapterId: string;
  chapterTitle: string;
  chapterIndex: number;
  chapters: number;
  book?: Book | null;
  /** 真人主播走直链，不在本地 audio 缓存里 */
  cached?: boolean;
}

const KEY = 'fanqie.audio.local.v1';
const LIMIT = 40;
const MAX_CACHED_CHAPTERS = 2000;

const fallbackBook = (bookId: string, bookTitle: string, book?: Book | null): Book => ({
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

function writeLocalAudioHistory(items: LocalAudioRecord[]) {
  try {
    localStorage.setItem(KEY, JSON.stringify(items.slice(0, LIMIT)));
  } catch {
    /* 存不下只影响本地历史与离线清单，不影响播放 */
  }
}

export function rememberAudioListen(input: RememberAudio) {
  const old = readLocalAudioHistory().find((it) => it.book.id === input.bookId);
  const cached = new Set(old?.cachedChapterIds || []);
  if (input.cached && input.chapterId) cached.add(input.chapterId);
  const cachedChapterIds = [...cached].slice(-MAX_CACHED_CHAPTERS);
  const record: LocalAudioRecord = {
    book: fallbackBook(input.bookId, input.bookTitle, input.book || old?.book),
    chapterId: input.chapterId,
    chapterTitle: input.chapterTitle,
    chapterIndex: Math.max(0, input.chapterIndex),
    chapters: Math.max(0, input.chapters),
    updatedAt: new Date().toISOString(),
    cachedChapterIds,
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
}) {
  const all = readLocalAudioHistory();
  const old = all.find((it) => it.book.id === input.bookId);
  const base: LocalAudioRecord = old ?? {
    book: fallbackBook(input.bookId, input.bookTitle),
    chapterId: input.chapterId,
    chapterTitle: input.chapterTitle,
    chapterIndex: input.chapterIndex,
    chapters: input.chapters,
    updatedAt: new Date().toISOString(),
    cachedChapterIds: [],
  };
  const cached = new Set(base.cachedChapterIds);
  cached.add(input.chapterId);
  const record: LocalAudioRecord = {
    ...base,
    book: { ...base.book, audio: true },
    chapters: Math.max(base.chapters, input.chapters),
    cachedChapterIds: [...cached].slice(-MAX_CACHED_CHAPTERS),
  };
  writeLocalAudioHistory([record, ...all.filter((it) => it.book.id !== input.bookId)]);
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
