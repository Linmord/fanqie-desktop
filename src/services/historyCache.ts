import type { BookshelfItem } from '@/types';

/** 历史阅读缓存：书架历史页与侧栏「最近在看」共用同一份，先出旧数据再后台同步。 */
export const HIST_CACHE_KEY = 'fanqie.history.v2';
export const HIST_CACHE_LIMIT = 600;
const LEGACY_HIST_CACHE_KEY = 'fanqie.history.v1';

export interface HistoryCache {
  items: BookshelfItem[];
  at: number;
}

function cacheKey(scope: string): string {
  return `${HIST_CACHE_KEY}.${scope || 'guest'}`;
}

function parseCache(text: string | null): HistoryCache | null {
  if (!text) return null;
  try {
    const raw = JSON.parse(text);
    if (!raw || !Array.isArray(raw.items)) return null;
    return { items: raw.items as BookshelfItem[], at: Number(raw.at) || 0 };
  } catch {
    return null;
  }
}

export function readHistoryCache(scope = 'guest'): HistoryCache {
  try {
    if (typeof localStorage === 'undefined') return { items: [], at: 0 };
    const key = cacheKey(scope);
    const current = parseCache(localStorage.getItem(key));
    if (current) return current;
    const legacy = parseCache(localStorage.getItem(LEGACY_HIST_CACHE_KEY));
    if (!legacy) return { items: [], at: 0 };
    localStorage.setItem(key, JSON.stringify(legacy));
    localStorage.removeItem(LEGACY_HIST_CACHE_KEY);
    return legacy;
  } catch {
    return { items: [], at: 0 };
  }
}

export function writeHistoryCache(items: BookshelfItem[], scope = 'guest') {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(
      cacheKey(scope),
      JSON.stringify({ at: Date.now(), items: items.slice(0, HIST_CACHE_LIMIT) }),
    );
  } catch {
    /* 存不下就算了，只是少了秒开 */
  }
}
