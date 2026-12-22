export type ShelfProgressKind = 'novel' | 'audio' | 'comic' | 'drama';

export interface ShelfProgressFields {
  lastReadChapterId?: string;
  lastReadIndex?: number;
  chapterCount?: number;
  lastChapterAt?: string;
  updatedAt?: string;
}

export function shelfProgressUnit(kind: ShelfProgressKind): '章' | '话' | '集' {
  if (kind === 'novel') return '章';
  if (kind === 'comic') return '话';
  return '集';
}

export function shelfChapterProgress(item: ShelfProgressFields, kind: ShelfProgressKind): string | null {
  const { lastReadChapterId, lastReadIndex, chapterCount } = item;
  if (
    !lastReadChapterId
    || lastReadIndex == null
    || !chapterCount
    || !Number.isFinite(lastReadIndex)
    || lastReadIndex < 0
    || !Number.isFinite(chapterCount)
    || chapterCount <= 0
  ) {
    return null;
  }
  const total = Math.floor(chapterCount);
  const read = Math.min(total, Math.floor(lastReadIndex) + 1);
  return `${read}/${total} ${shelfProgressUnit(kind)}`;
}

export function shelfHasUpdate(item: ShelfProgressFields): boolean {
  const { lastReadChapterId, lastReadIndex, chapterCount, lastChapterAt, updatedAt } = item;
  if (
    !lastReadChapterId
    || lastReadIndex == null
    || !chapterCount
    || !lastChapterAt
    || !updatedAt
    || !Number.isFinite(lastReadIndex)
    || lastReadIndex < 0
    || !Number.isFinite(chapterCount)
    || chapterCount <= 0
  ) {
    return false;
  }
  const total = Math.floor(chapterCount);
  if (Math.floor(lastReadIndex) + 1 >= total) return false;
  const chapterAt = Date.parse(lastChapterAt);
  const readAt = Date.parse(updatedAt);
  return Number.isFinite(chapterAt) && Number.isFinite(readAt) && chapterAt > readAt;
}

export function shelfUpdatedBookIds<T extends ShelfProgressFields & { book: { id: string } }>(
  items: T[],
): Set<string> {
  return new Set(items.filter((item) => shelfHasUpdate(item)).map((item) => item.book.id));
}
