import type { BookshelfItem } from '@/types';

/** 历史阅读缓存：书架历史页与侧栏「最近在看」共用同一份，先出旧数据再后台同步。 */
export const HIST_CACHE_KEY = 'fanqie.history.v1';
export const HIST_CACHE_LIMIT = 600;

export interface HistoryCache {
  items: BookshelfItem[];
  at: number;
}

export function readHistoryCache(): HistoryCache {
  try {
    if (typeof localStorage === 'undefined') return { items: [], at: 0 };
    const raw = JSON.parse(localStorage.getItem(HIST_CACHE_KEY) || 'null');
    if (!raw || !Array.isArray(raw.items) || raw.items.length === 0) return { items: [], at: 0 };
    return { items: raw.items as BookshelfItem[], at: Number(raw.at) || 0 };
  } catch {
    return { items: [], at: 0 };
  }
}

export function writeHistoryCache(items: BookshelfItem[]) {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(
      HIST_CACHE_KEY,
      JSON.stringify({ at: Date.now(), items: items.slice(0, HIST_CACHE_LIMIT) }),
    );
  } catch {
    /* 存不下就算了，只是少了秒开 */
  }
}
