import * as api from '@/services/api';
import type { Book, Chapter } from '@/types';

/**
 * 书目详情与目录的内存缓存。
 *
 * 目录动辄几百章（剑来 582 章），每次从正文退回目录页、或从目录页再进正文，
 * 组件都重新挂载、store 也拿不到上次的数据，于是又拉一遍整本目录——白屏一两秒。
 * 页面级的 state 留不住这类数据，用模块级缓存跨路由复用，同一本书 10 分钟内只拉一次。
 */

export interface Catalog {
  book: Book | null;
  chapters: Chapter[];
  at: number;
}

const TTL = 10 * 60 * 1000;
/** 同时记住几本书，翻书柜时不至于把刚看过的挤掉 */
const MAX_BOOKS = 6;

const cache = new Map<string, Catalog>();
const inflight = new Map<string, Promise<Catalog>>();

function touch(id: string) {
  const hit = cache.get(id);
  if (!hit) return;
  cache.delete(id);
  cache.set(id, hit);
  while (cache.size > MAX_BOOKS) cache.delete(cache.keys().next().value!);
}

/** 只读缓存，不触发请求；命中且没过期才有值 */
export function peekCatalog(id: string): Catalog | null {
  const hit = cache.get(id);
  if (!hit) return null;
  if (Date.now() - hit.at > TTL) {
    cache.delete(id);
    return null;
  }
  touch(id);
  return hit;
}

/** 取详情 + 目录：命中缓存直接返回，否则合并成一次请求（并发调用共用同一个 Promise） */
export function loadCatalog(id: string): Promise<Catalog> {
  const hit = peekCatalog(id);
  if (hit) return Promise.resolve(hit);
  const running = inflight.get(id);
  if (running) return running;

  // 详情和目录分开兜：断网时详情可能因为「没有离线缓存」先失败，
  // 但目录还能从本地拼出来——两个一起 Promise.all 会把这种情况也判成失败，
  // 阅读页就停在「正在打开…」上。现在只要目录拿到就不算失败。
  const detail = api.bookDetail(id).catch(() => null);
  const p = Promise.all([detail, api.chapters(id)])
    .then(([book, chapters]) => {
      const entry: Catalog = { book, chapters, at: Date.now() };
      // 详情取失败时不写缓存，免得把「书籍不存在」钉住 10 分钟
      if (book) {
        cache.set(id, entry);
        touch(id);
      }
      return entry;
    })
    .finally(() => inflight.delete(id));

  inflight.set(id, p);
  return p;
}

/** 只要目录：阅读页不关心书名简介，能省一次详情请求就省 */
export async function loadChapters(id: string): Promise<Chapter[]> {
  const hit = peekCatalog(id);
  if (hit) return hit.chapters;
  const entry = await loadCatalog(id);
  return entry.chapters;
}

/** 手动塞回最新数据（比如详情页发现目录变了） */
export function putCatalog(id: string, book: Book | null, chapters: Chapter[]) {
  if (!book) return;
  cache.set(id, { book, chapters, at: Date.now() });
  touch(id);
}

export function clearCatalog() {
  cache.clear();
  inflight.clear();
}
