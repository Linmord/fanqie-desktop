import type { OfflineItem } from '@/types';

/** 书架 / 历史 / 离线三处共用的分类 */
export type ShelfKind = 'novel' | 'comic' | 'drama';

export const KIND_LABELS: Record<ShelfKind, string> = {
  novel: '小说',
  comic: '漫画',
  drama: '短剧',
};

export const KIND_ORDER: ShelfKind[] = ['novel', 'comic', 'drama'];

/** 书籍条目按类型归类：短剧优先，其次漫画，其余都算小说 */
export function bookKind(b?: { comic?: boolean; drama?: boolean }): ShelfKind {
  if (b?.drama) return 'drama';
  if (b?.comic) return 'comic';
  return 'novel';
}

/** 离线条目只有漫画标记；没有短剧离线下载 */
export function offlineKind(it: OfflineItem): ShelfKind {
  return it.comic ? 'comic' : 'novel';
}

/** 从 URL 参数里解析分类，非法值当「全部」 */
export function parseKind(raw: string | null): '' | ShelfKind {
  return raw === 'novel' || raw === 'comic' || raw === 'drama' ? raw : '';
}

/** 数出每个分类有多少条 */
export function countKinds<T>(list: T[], of: (x: T) => ShelfKind): Record<ShelfKind, number> {
  const out: Record<ShelfKind, number> = { novel: 0, comic: 0, drama: 0 };
  for (const item of list) out[of(item)]++;
  return out;
}
