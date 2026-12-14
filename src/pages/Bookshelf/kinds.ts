import type { OfflineItem } from '@/types';

/** 书架 / 历史 / 离线三处共用的分类 */
export type ShelfKind = 'novel' | 'audio' | 'comic' | 'drama';

export const KIND_LABELS: Record<ShelfKind, string> = {
  novel: '小说',
  audio: '听书',
  comic: '漫画',
  drama: '短剧',
};

export const KIND_ORDER: ShelfKind[] = ['novel', 'audio', 'comic', 'drama'];

/** 书籍条目按类型归类：短剧优先，其次听书、漫画，其余都算小说 */
export function bookKind(b?: { audio?: boolean; comic?: boolean; drama?: boolean }): ShelfKind {
  if (b?.drama) return 'drama';
  if (b?.audio) return 'audio';
  if (b?.comic) return 'comic';
  return 'novel';
}

/** 离线条目：本地听书清单单独带 audio 标记 */
export function offlineKind(it: OfflineItem | { audio?: boolean; comic?: boolean; drama?: boolean }): ShelfKind {
  if ('drama' in it && it.drama) return 'drama';
  if ('audio' in it && it.audio) return 'audio';
  return it.comic ? 'comic' : 'novel';
}

/** 从 URL 参数里解析分类，非法值当「全部」 */
export function parseKind(raw: string | null): '' | ShelfKind {
  return raw === 'novel' || raw === 'audio' || raw === 'comic' || raw === 'drama' ? raw : '';
}

/** 数出每个分类有多少条 */
export function countKinds<T>(list: T[], of: (x: T) => ShelfKind): Record<ShelfKind, number> {
  const out: Record<ShelfKind, number> = { novel: 0, audio: 0, comic: 0, drama: 0 };
  for (const item of list) out[of(item)]++;
  return out;
}
